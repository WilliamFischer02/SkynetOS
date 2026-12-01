/**
 * SkynetOS never presses its own buttons (docs/07 § JARVIS Voice; docs/13 § Safety).
 *
 * The gesture switch, RE-ARM, ARM and a confirmation's "Launch" exist to take a hand. With voice
 * and desktop control on, a sentence could reach them through the desktop helper: "press the re-arm
 * button on the Jarvis window" went to the planner, came back as `uiaClick` on JARVIS, passed
 * `normalisePlan`, and the helper sent a real click (found by review, 2026-11-29). The rule that
 * closes it is kept where a pressing operation is SENT, in the one function every plan step,
 * remembered plan and taught action's replay passes through (`request`, services/desktop.ts), and in
 * dictation's own typing; the name check in the planner is a courtesy on top.
 *
 * Nothing here starts the helper: a request that is not refused answers "not running".
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: undefined, BrowserWindow: undefined, screen: undefined }));

import {
  OWN_WINDOW_CLICK,
  OWN_WINDOW_KEYS,
  PRESSING_OPS,
  namesOwnWindow,
  normalisePlan,
  ownWindowRefusal,
  type OwnWindowFacts
} from '../packages/shared/desktop.js';
import { desktopAutomationRecent, helperRequest, ownFactsFrom, ownRefusalFor, setOwnWindowFactsForTest } from '../src/main/services/desktop.js';

const NEITHER: OwnWindowFacts = { focusIsOwn: false, pointerIsOwn: false };
const FOCUS: OwnWindowFacts = { focusIsOwn: true, pointerIsOwn: false };
const POINTER: OwnWindowFacts = { focusIsOwn: false, pointerIsOwn: true };
const NOT_RUNNING = /NOT RUNNING/;

afterEach(() => setOwnWindowFactsForTest(null));

describe('the rule, for every operation the helper has', () => {
  it('a click is refused when the pointer is over one of our windows, and only then', () => {
    expect(ownWindowRefusal('click', POINTER)).toBe(OWN_WINDOW_CLICK);
    expect(ownWindowRefusal('click', FOCUS)).toBeNull();
    expect(ownWindowRefusal('click', NEITHER)).toBeNull();
  });

  it('keys and a key combination are refused when one of our windows has the focus, and only then', () => {
    for (const op of ['keys', 'combo']) {
      expect(ownWindowRefusal(op, FOCUS)).toBe(OWN_WINDOW_KEYS);
      expect(ownWindowRefusal(op, POINTER)).toBeNull();
      expect(ownWindowRefusal(op, NEITHER)).toBeNull();
    }
  });

  it('moving the pointer, the wheel, and managing a window press nothing and are never refused', () => {
    expect([...PRESSING_OPS].sort()).toEqual(['click', 'combo', 'keys']);
    for (const op of ['mouse', 'wheel', 'focus', 'place', 'windows', 'fgtitle', 'uiafind', 'launch', 'lnk', 'record', 'ping']) {
      expect(ownWindowRefusal(op, { focusIsOwn: true, pointerIsOwn: true })).toBeNull();
    }
  });

  it('the refusal is in words a person can be told', () => {
    expect(OWN_WINDOW_CLICK).toMatch(/my own windows/);
    expect(OWN_WINDOW_KEYS).toMatch(/take your hand/);
  });
});

describe('kept where the operation is SENT (services/desktop.ts `request`)', () => {
  it('every pressing operation aimed at one of our windows comes back refused, without reaching the helper', async () => {
    setOwnWindowFactsForTest(() => ({ focusIsOwn: true, pointerIsOwn: true }));
    for (const op of PRESSING_OPS) {
      const answer = await helperRequest(op, { button: 'left', text: ' ', keys: ['enter'] });
      expect(answer).toMatchObject({ ok: false, own: true });
      expect(answer['error']).toBe(op === 'click' ? OWN_WINDOW_CLICK : OWN_WINDOW_KEYS);
    }
  });

  it('aimed elsewhere, it is not refused by this rule (here the helper is simply not running)', async () => {
    setOwnWindowFactsForTest(() => NEITHER);
    for (const op of PRESSING_OPS) {
      const answer = await helperRequest(op, {});
      expect(answer['own']).toBeUndefined();
      expect(String(answer['error'])).toMatch(NOT_RUNNING);
    }
  });

  it('a click with the pointer over JARVIS is refused even when another program has the focus; keys only into our focus', async () => {
    setOwnWindowFactsForTest(() => POINTER);
    expect((await helperRequest('click', { button: 'left' }))['own']).toBe(true);
    expect((await helperRequest('keys', { text: 'hello' }))['own']).toBeUndefined();
    setOwnWindowFactsForTest(() => FOCUS);
    expect((await helperRequest('combo', { keys: ['tab'] }))['own']).toBe(true);
    expect((await helperRequest('keys', { text: ' ' }))['own']).toBe(true);
    expect((await helperRequest('click', { button: 'left' }))['own']).toBeUndefined();
  });

  it('fails closed: if it cannot be known whose window it is, nothing is pressed', async () => {
    setOwnWindowFactsForTest(() => { throw new Error('the window list is gone'); });
    for (const op of PRESSING_OPS) expect(ownRefusalFor(op)).not.toBeNull();
    // With Electron itself unavailable (as here, with the test's probe removed) the answer is the same.
    setOwnWindowFactsForTest(null);
    for (const op of PRESSING_OPS) expect((await helperRequest(op, {}))['own']).toBe(true);
  });

  it('a pressing request counts as automation for two seconds: the switch and RE-ARM wait for it to be over', async () => {
    setOwnWindowFactsForTest(() => NEITHER);
    await helperRequest('click', { button: 'left' });
    expect(desktopAutomationRecent(2000)).toBe(true);
    await new Promise((done) => setTimeout(done, 60));
    expect(desktopAutomationRecent(30)).toBe(false);
    // Looking is not pressing.
    await helperRequest('windows', {});
    expect(desktopAutomationRecent(30)).toBe(false);
  });

  it('the guard is the first thing `request` does, and every road to the helper is that function', () => {
    const desktop = readFileSync(resolve(__dirname, '../src/main/services/desktop.ts'), 'utf8');
    const body = desktop.slice(desktop.indexOf('function request(op: string'));
    const guard = body.indexOf('const refusal = ownRefusalFor(op);');
    const write = body.indexOf('child!.stdin!.write(');
    expect(guard).toBeGreaterThan(0);
    expect(write).toBeGreaterThan(guard);
    // One place writes to the helper's stdin, and `helperRequest` (the replay's door) is `request`.
    expect(desktop.match(/stdin!?\.write\(/g)).toHaveLength(1);
    expect(desktop).toMatch(/export function helperRequest\([^)]*\): Promise<Record<string, unknown>> \{\s*return request\(op, params, timeoutMs\);/);
    // `uiaClick` also refuses by process id where its window is resolved, before it focuses anything.
    const uia = desktop.slice(desktop.indexOf("case 'uiaClick': {"));
    expect(uia.indexOf('if (isOwnHandle(win.handle)) return fail(OWN_WINDOW_CLICK);')).toBeGreaterThan(0);
    expect(uia.indexOf('if (isOwnHandle(win.handle)) return fail(OWN_WINDOW_CLICK);')).toBeLessThan(uia.indexOf("await request('focus'"));
    expect(desktop).toContain('pidOfHandle.get(handle) === process.pid');
  });

  it('a taught action\'s replay and a remembered plan have no other road', () => {
    const recorder = readFileSync(resolve(__dirname, '../src/main/services/action-recorder.ts'), 'utf8');
    for (const op of PRESSING_OPS) expect(recorder).toContain(`helperRequest('${op}'`);
    expect(recorder).not.toMatch(/stdin|SendKeys|SendInput/);
    for (const file of ['action-memory.ts', 'teach.ts', 'planner.ts']) {
      const source = readFileSync(resolve(__dirname, '../src/main/services', file), 'utf8');
      expect(source).not.toMatch(/stdin!?\.write|SendKeys|SendInput|child_process/);
    }
  });

  it('dictation, which types by its own road, asks the same question before it types', () => {
    const dictate = readFileSync(resolve(__dirname, '../src/main/services/dictate.ts'), 'utf8');
    const body = dictate.slice(dictate.indexOf('export function typeText(text: string)'));
    const guard = body.indexOf("const refusal = ownRefusalFor('keys');");
    expect(guard).toBeGreaterThan(0);
    expect(body.indexOf("spawn('powershell.exe'")).toBeGreaterThan(guard);
    expect(dictate.match(/SendKeys\]::SendWait/g)).toHaveLength(1);
    // The lock on the switch and RE-ARM is stamped when the typing ENDS as well as when it starts:
    // every take, and the Enter of "send it", go through this one function.
    expect(body).toMatch(/const finish = \(\): void => \{ if \(!done\) \{ done = true; lastTypedAt = Date\.now\(\);/);
    const target = readFileSync(resolve(__dirname, '../src/main/services/dictate-target.ts'), 'utf8');
    expect(target).toContain("await typeText('\\n');");
    expect(target).not.toMatch(/SendKeys\]|stdin!?\.write/);
  });
});

/*
 * The console (docs/12; merged 2026-11-30). Every embedded agent's terminal is drawn inside that one
 * window, which is this process's own. So the rule above is also the one by which the desktop
 * helper never types into an agent's session and never clicks the strip that answers its prompts.
 */
describe('the console window is one of ours: no plan, replay or dictation reaches an embedded agent', () => {
  type Bounds = { x: number; y: number; width: number; height: number };
  const win = (bounds: Bounds, over: Partial<Record<'isDestroyed' | 'isVisible' | 'isMinimized', () => boolean>> = {}) =>
    ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getBounds: () => bounds, ...over });
  const theConsole = win({ x: 200, y: 90, width: 1500, height: 900 });
  const hiddenBoard = win({ x: 0, y: 0, width: 1920, height: 1080 }, { isVisible: () => false });
  /** Over the answer strip, under an agent's terminal. */
  const ON_THE_STRIP = { x: 900, y: 900 };
  const ELSEWHERE = { x: 1800, y: 40 };

  it('focused, as it is at launch: keys and text are refused, so nothing is typed into an agent\'s terminal or its prompt box', async () => {
    const facts = ownFactsFrom(theConsole, [theConsole, hiddenBoard], ELSEWHERE);
    expect(facts).toEqual({ focusIsOwn: true, pointerIsOwn: false });
    setOwnWindowFactsForTest(() => facts);
    // Enter is what ACCEPT sends; "1" is the first choice of a permission prompt.
    expect(await helperRequest('keys', { text: '1' })).toMatchObject({ ok: false, own: true, error: OWN_WINDOW_KEYS });
    expect(await helperRequest('combo', { keys: ['enter'] })).toMatchObject({ ok: false, own: true, error: OWN_WINDOW_KEYS });
    // Dictation asks the same question by the same function before it types anywhere.
    expect(ownRefusalFor('keys')).toBe(OWN_WINDOW_KEYS);
  });

  it('under the pointer: a click is refused, so ACCEPT, STOP and RESTART are not pressed, whoever has the focus', async () => {
    const facts = ownFactsFrom(null, [theConsole, hiddenBoard], ON_THE_STRIP);
    expect(facts).toEqual({ focusIsOwn: false, pointerIsOwn: true });
    setOwnWindowFactsForTest(() => facts);
    expect(await helperRequest('click', { button: 'left' })).toMatchObject({ ok: false, own: true, error: OWN_WINDOW_CLICK });
  });

  it('minimised or hidden it is under no pointer, and the board hidden behind it never is', () => {
    expect(ownFactsFrom(null, [win(theConsole.getBounds(), { isMinimized: () => true }), hiddenBoard], ON_THE_STRIP)).toEqual(NEITHER);
    expect(ownFactsFrom(null, [hiddenBoard], ON_THE_STRIP)).toEqual(NEITHER);
    expect(ownFactsFrom(null, [theConsole], ELSEWHERE)).toEqual(NEITHER);
  });

  it('is asked of Electron\'s own list of this process\'s windows, which the console is on', () => {
    const service = readFileSync(resolve(__dirname, '../src/main/services/desktop.ts'), 'utf8');
    expect(service).toContain('return ownFactsFrom(BrowserWindow.getFocusedWindow(), BrowserWindow.getAllWindows(), screen.getCursorScreenPoint());');
    expect(readFileSync(resolve(__dirname, '../src/main/services/console-window.ts'), 'utf8')).toMatch(/const win = new BrowserWindow\(\{/);
    // The embedded terminal is a page element of that window, not a window of another process.
    expect(readFileSync(resolve(__dirname, '../src/renderer/ui/console/panes.tsx'), 'utf8')).toMatch(/from '@xterm\/xterm'/);
    // Its title is one the planner's courtesy check knows, too.
    expect(namesOwnWindow('SkynetOS')).toBe(true);
  });
});

describe('the planner\'s courtesy: a planned click never names a SkynetOS window', () => {
  const CTX = { apps: [], monitors: 3 };

  it('knows its own names', () => {
    for (const own of ['JARVIS', 'the Jarvis window', 'SkynetOS', 'Skynet OS', 'skynetos - board', 'JARVIS Voice']) expect(namesOwnWindow(own)).toBe(true);
    for (const other of ['Notepad', 'Firefox', 'After Effects', 'jarvisoft', 'Task Manager']) expect(namesOwnWindow(other)).toBe(false);
  });

  it('drops every click the reviewer got through, and says why', () => {
    for (const control of ['RE-ARM', 'GESTURES OFF', 'ARM', 'Launch', 'GESTURE']) {
      const out = normalisePlan([{ kind: 'uiaClick', window: 'JARVIS', control }], CTX);
      expect(out.steps).toEqual([]);
      expect(out.dropped.join(' ')).toMatch(/SkynetOS's own window/);
    }
    expect(normalisePlan([{ kind: 'uiaClick', window: 'SkynetOS', control: 'Launch' }], CTX).steps).toEqual([]);
  });

  it('still lets a plan bring its own window forward or place it: that is window management', () => {
    expect(normalisePlan([{ kind: 'focus', window: 'JARVIS' }], CTX).steps).toEqual([{ kind: 'focus', window: 'JARVIS' }]);
    expect(normalisePlan([{ kind: 'place', window: 'JARVIS', monitor: 2 }], CTX).steps).toEqual([{ kind: 'place', window: 'JARVIS', monitor: 2 }]);
  });

  it('and still lets it click in somebody else\'s', () => {
    expect(normalisePlan([{ kind: 'uiaClick', window: 'Notepad', control: 'File' }], CTX).steps).toEqual([{ kind: 'uiaClick', window: 'Notepad', control: 'File' }]);
  });
});
