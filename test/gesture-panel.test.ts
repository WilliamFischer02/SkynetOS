import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CheckLine } from '../packages/shared/hand-frame.js';
import { GESTURE_OS_OFF, type GestureOsFault, type GestureOsPhase, type GestureOsStatus, type GesturePauseCode } from '../packages/shared/gesture-os-status.js';
import { CHECK_ORDER, FAULT_WORDS, GESTURE_SAY, PAUSED_DO, PAUSE_WHY, clockTime, gestureView, pausedLine, type GestureLamp } from '../packages/shared/gesture-os-words.js';
import { HANDS_ONLY_CONTROLS, HOLOGRAM_CONTROLS } from '../packages/shared/hologram-control.js';
import { GestureIndicator, lampRows } from '../src/renderer/hologram/GestureIndicator.js';
import { GesturePanel, byHand, handsOnlyClick, type GesturePanelProps } from '../src/renderer/hologram/GesturePanel.js';
import type { GestureOsSnapshot } from '../src/renderer/hologram/gestureOs.js';

/**
 * The GESTURE panel and the indicator, rendered to markup with no window (react-dom/server): what
 * is on the page in each state, and which elements a voice could or could not find. Nothing here
 * proves how it LOOKS: that is not yet seen on a screen, and docs/11 § Gesture control says so.
 */

const PHASES: GestureOsPhase[] = ['off', 'starting', 'checking', 'paused', 'armed', 'stopped', 'fault'];
const noop = (): void => undefined;
const status = (over: Partial<GestureOsStatus> = {}): GestureOsStatus => ({ ...GESTURE_OS_OFF, ...over });
/** Switched on and healthy: the injector reporting, the stop key registered, the thresholds in force. */
const on = (phase: GestureOsPhase, over: Partial<GestureOsStatus> = {}): GestureOsStatus =>
  status({ enabled: true, phase, injector: { held: { left: false, right: false, ctrl: false }, blocked: false }, stopKey: 'Control+Alt+Backspace', pinch: { on: 0.15, off: 0.25 }, ...over });
// Comments go before the union is read: a comment inside one may hold a semicolon or an apostrophe.
const FAULTS = [...readFileSync(join(process.cwd(), 'packages/shared/gesture-os-status.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').match(/export type GestureOsFault =([^;]+);/)![1]!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1] as GestureOsFault);
const snap = (s: GestureOsStatus | null, over: Partial<GestureOsSnapshot> = {}): GestureOsSnapshot => ({ supported: true, status: s, message: null, busy: null, ...over });

function panel(s: GestureOsSnapshot, over: Partial<GesturePanelProps> = {}): string {
  return renderToStaticMarkup(createElement(GesturePanel, { snap: s, onSwitch: noop, onArm: noop, onPause: noop, onRearm: noop, onCheck: noop, onRefused: noop, onDone: noop, ...over }));
}
const indicator = (s: GestureOsStatus | null, compact = false): string => renderToStaticMarkup(createElement(GestureIndicator, { status: s, compact }));

/** Every opening tag in a piece of markup, with its attributes as written. */
const tags = (html: string): string[] => [...html.matchAll(/<[a-z][^>]*>/g)].map((m) => m[0]);
const attr = (tag: string, name: string): string | null => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

const ALL_PASS: CheckLine[] = CHECK_ORDER.map((id, i) => ({ n: i + 1, id, state: 'pass', value: `figure ${i + 1}` }));

describe('the switch and RE-ARM take a hand (docs/13 S3, S5)', () => {
  const stopped = panel(snap(on('stopped', { indicator: { state: 'stopped', reason: 'emergency-stop' } })));

  it('both are on the page, as buttons, and neither can be found by a control id', () => {
    for (const name of HANDS_ONLY_CONTROLS) {
      const own = tags(stopped).filter((tag) => attr(tag, 'data-hands-only') === name);
      expect(own.length, name).toBe(1);
      expect(own[0]!.startsWith('<button'), name).toBe(true);
      // The voice path looks a control up by `data-control` and clicks it. There is nothing to look up.
      expect(attr(own[0]!, 'data-control'), name).toBeNull();
      expect(own[0]!, name).not.toMatch(/data-control/);
    }
  });

  it('every control id on the panel is one a voice may press, and none of them is the switch or RE-ARM', () => {
    for (const phase of PHASES) {
      const html = panel(snap(on(phase)));
      const ids = tags(html).map((tag) => attr(tag, 'data-control')).filter((id): id is string => id !== null);
      expect(ids, phase).toEqual(['btn-gesture-arm', 'btn-gesture-pause', 'btn-gesture-check']);
      for (const id of ids) {
        expect(HOLOGRAM_CONTROLS as readonly string[]).toContain(id);
        expect(HANDS_ONLY_CONTROLS as readonly string[]).not.toContain(id);
      }
      // No element is both.
      for (const tag of tags(html)) expect(attr(tag, 'data-control') !== null && attr(tag, 'data-hands-only') !== null, tag).toBe(false);
    }
  });

  it('acts only on an event the browser vouches for', () => {
    expect(byHand({ isTrusted: true })).toBe(true);
    for (const event of [{ isTrusted: false }, {}, null, undefined, { isTrusted: 'true' }, { isTrusted: 1 }]) expect(byHand(event as never)).toBe(false);

    const log: string[] = [];
    const click = handsOnlyClick(() => log.push('acted'), () => log.push('refused'));
    click({ nativeEvent: { isTrusted: true } });
    // A click made by script: what a spoken "press" is (HologramApp, `el.click()`), and `dispatchEvent`.
    click({ nativeEvent: { isTrusted: false } });
    click({ nativeEvent: {} });
    click({ nativeEvent: null });
    click({});
    expect(log).toEqual(['acted', 'refused', 'refused', 'refused', 'refused']);
  });

  it('both are built with that handler and no other', () => {
    const src = readFileSync(join(process.cwd(), 'src/renderer/hologram/GesturePanel.tsx'), 'utf8');
    const buttons = [...src.matchAll(/<button\b[\s\S]*?>\s*\n/g)].map((m) => m[0]).filter((b) => b.includes('data-hands-only'));
    expect(buttons.length).toBe(2);
    for (const button of buttons) {
      expect(button).toMatch(/onClick=\{handsOnlyClick\(/);
      expect(button).not.toMatch(/data-control/);
    }
    // And the two callbacks that move the switch and clear a stop are reached from nowhere else in the file.
    expect(src.match(/onSwitch\(/g)?.length).toBe(1);
    expect(src.match(/handsOnlyClick\(onRearm,/g)?.length).toBe(1);
    expect(src.match(/onRearm/g)?.length).toBe(3);
  });

  it('nothing in the renderer but the panel\'s two handlers reaches the channels that flip the switch or re-arm', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name)) files.push(full);
      }
    };
    walk(join(process.cwd(), 'src/renderer'));
    const read = (file: string): string => readFileSync(file, 'utf8');
    const naming = (pattern: RegExp): string[] => files.filter((file) => pattern.test(read(file))).map((file) => file.replace(/\\/g, '/').replace(/^.*\/src\/renderer\//, ''));

    // The channel names are spelled in one file that can CALL them, the store. Since 2026-11-30 they are
    // also two keys of the armed policy's lists (ui/armedConfirm.ts), which must name every channel there
    // is to be total (test/armed-confirm.test.ts); that file names them and can call neither:
    expect(naming(/gestureOs:setEnabled|gestureOs:rearm/)).toEqual(['hologram/gestureOs.ts', 'ui/armedConfirm.ts']);
    const policy = read(join(process.cwd(), 'src/renderer/ui/armedConfirm.ts'));
    // each name stands there exactly once, as the key of an entry and its reason;
    for (const name of ['gestureOs:setEnabled', 'gestureOs:rearm']) {
      expect(policy.split(name).length - 1, name).toBe(1);
      expect(policy, name).toMatch(new RegExp(`\\n  '${name}': '[^'\\n]+',?\\n`));
    }
    // the bridge is reached there for two things only, the status read and the confirmation itself;
    expect([...policy.matchAll(/(?:window\.skynet|api)\[([^\]]+)\]/g)].map((m) => m[1]).sort()).toEqual(["'command:confirmDestructive'", "'gestureOs:status'", "'gestureOs:status'"]);
    // and its lists are never walked or indexed to make a call out of a name.
    expect(policy).not.toMatch(/Object\.(?:keys|entries|values)\(|\bfor \(|\.forEach\(|\.map\(/);
    // The store's two functions are called from one place, the panel's wiring in the page.
    expect(naming(/gestureOs\.setEnabled\(|gestureOs\.rearm\(/)).toEqual(['ui/HologramApp.tsx']);
    const page = read(join(process.cwd(), 'src/renderer/ui/HologramApp.tsx'));
    expect(page.match(/gestureOs\.setEnabled\(/g)?.length).toBe(1);
    expect(page.match(/gestureOs\.rearm\(/g)?.length).toBe(1);
    expect(page).toMatch(/onSwitch=\{\(on\) => void gestureOs\.setEnabled\(on\)\}/);
    expect(page).toMatch(/onRearm=\{\(\) => void gestureOs\.rearm\(\)\}/);
    // Where a sentence is acted on, and the palette: neither file can name either.
    for (const file of ['src/renderer/ui/actOnIntent.ts', 'src/renderer/ui/CommandPalette.tsx']) {
      expect(read(join(process.cwd(), file)), file).not.toMatch(/setEnabled'\]\(|gestureOs:setEnabled|gestureOs:rearm|gestureOs\.rearm|gestureOs\.setEnabled/);
    }
  });

  it('ARM arms at once only for a click the browser vouches for; any other click is a sentence, and a sentence waits for a hand', () => {
    const read = (file: string): string => readFileSync(join(process.cwd(), file), 'utf8');
    // The button decides which it was, at the element.
    expect(read('src/renderer/hologram/GesturePanel.tsx')).toMatch(/data-control="btn-gesture-arm"[^>]*onClick=\{\(event\) => onArm\(byHand\(event\.nativeEvent\)\)\}/);
    // The page: vouched for, the button's arm; not vouched for (a spoken "press" is a scripted click), the sentence's request.
    const page = read('src/renderer/ui/HologramApp.tsx');
    expect(page).toMatch(/onArm=\{\(byHand\) => void \(byHand \? gestureOs\.arm\(\) : gestureOs\.voice\('arm'\)\)\}/);
    // The store: only `arm` tells main a hand pressed it. `voice` calls resume with nothing, which main treats as a sentence.
    const store = read('src/renderer/hologram/gestureOs.ts');
    expect(store.match(/resume\(ARM_BY_HAND\)/g)?.length).toBe(1);
    expect(store).toMatch(/arm: \(\): Promise<GestureOsReply \| null> => ask\('arm', \(b\) => b\.resume\(ARM_BY_HAND\)\)/);
    // (2026-12-05: its pause says a sentence did it, so the status can say why; it pauses the same.)
    expect(store).toMatch(/carryOutGestureVoice\(request, \{ status: b\.status, resume: \(\) => b\.resume\(\), pause: \(\) => b\.pause\(PAUSE_BY_SENTENCE\), check: b\.check \}, options\)/);
    // The panel's PAUSE button, a person's press, says nothing of the kind.
    expect(store).toContain("pause: (): Promise<GestureOsReply | null> => ask('pause', (b) => b.pause()),");
    // The board: a sentence's api calls resume with nothing; only the palette's, a key press in that window, passes the word.
    const act = read('src/renderer/ui/actOnIntent.ts');
    expect(act.match(/\['gestureOs:resume'\]\(\)/g)?.length).toBe(1);
    expect(act.match(/\['gestureOs:resume'\]\(ARM_BY_HAND\)/g)?.length).toBe(1);
    // Where a sentence is acted on, `byHand` is never set.
    const spoken = /if \(intent\.control\.op === 'gesture'\) \{[\s\S]*?\n {6}\}/.exec(act)![0];
    expect(spoken).toContain('gestureRequest(intent.control.request');
    expect(spoken).not.toMatch(/byHand/);
    const palette = read('src/renderer/ui/CommandPalette.tsx');
    expect(palette.match(/gestureRequest\('arm', \{ byHand: true \}\)/g)?.length).toBe(1);
    // Nowhere else in the renderer is main told that a hand pressed ARM.
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name)) files.push(full);
      }
    };
    walk(join(process.cwd(), 'src/renderer'));
    const naming = files.filter((file) => /ARM_BY_HAND|resume'\]\('hand'\)|resume\('hand'\)/.test(readFileSync(file, 'utf8'))).map((file) => file.replace(/\\/g, '/').replace(/^.*\/src\/renderer\//, ''));
    expect(naming.sort()).toEqual(['hologram/gestureOs.ts', 'ui/actOnIntent.ts']);
  });

  it('says in the panel what it is waiting for, and that a click on ARM still arms at once', () => {
    const waiting = panel(snap(on('paused', { indicator: { state: 'paused', reason: 'show-hand' } })));
    expect(waiting).toContain('data-wait="show-hand"');
    expect(waiting).toContain('A sentence asked to arm, and a sentence arms nothing.');
    expect(waiting).toContain('A click on ARM arms at once.');
    // 2026-11-30: the motion, in the panel too. A hand held up and still arms nothing, and nothing here says to hold one.
    expect(waiting).toContain('Open your hand, close it, open it again, palm to the screen, and it arms.');
    expect(/data-wait="show-hand"[^>]*>([^<]*)</.exec(waiting)![1]).not.toMatch(/\bstill\b|\bhold\b|\bheld\b|show me/i);
    expect(waiting).toContain('PAUSED · OPEN CLOSE OPEN');
    // ARM is live while it waits: the hand is the other way in.
    expect(tags(waiting).find((t) => attr(t, 'data-control') === 'btn-gesture-arm')!).not.toMatch(/\sdisabled=""/);
    expect(panel(snap(on('paused')))).not.toContain('data-wait');
  });

  it('RE-ARM exists only while the emergency stop is latched, and says what it will and will not do', () => {
    for (const phase of PHASES) {
      const html = panel(snap(on(phase)));
      expect(html.includes('data-hands-only="gesture-rearm"'), phase).toBe(phase === 'stopped');
    }
    expect(stopped).toContain('Stopped by the emergency stop (CTRL + ALT + BACKSPACE).');
    expect(stopped).toContain('That key only latches: pressing it again clears nothing.');
    expect(stopped).toContain('It comes back paused.');
    expect(stopped).toContain('Move the mouse, then press RE-ARM');
    expect(stopped).toContain('Nothing else clears the stop: not the stop key, not a voice, not a gesture.');
    const named = panel(snap(on('stopped', { stopKey: 'Control+Alt+Escape' })));
    expect(named).toContain('Stopped by the emergency stop (CTRL + ALT + ESC).');
    // With no stop key to name, it names none: a default is never printed.
    const keyless = panel(snap(on('stopped', { stopKey: null })));
    expect(keyless).toContain('Stopped by the emergency stop. That key only latches');
    expect(keyless).not.toMatch(/BACKSPACE/);
  });
});

describe('the GESTURE panel: every state is drawn, none is blank', () => {
  it('says so when the running copy has no gesture control', () => {
    const html = panel(snap(null, { supported: false }));
    expect(html).toContain('NOT IN THIS COPY');
    expect(html).toContain(GESTURE_SAY.notInBuild);
    expect(html).not.toContain('data-hands-only');
  });

  it('says it is reading before main has answered, and shows a bridge that failed', () => {
    const html = panel(snap(null));
    expect(html).toContain('READING');
    expect(html).toContain('aria-busy="true"');
    expect(panel(snap(null, { message: { text: 'MAIN DID NOT ANSWER: no handler', tone: 'fault' } }))).toContain('MAIN DID NOT ANSWER: no handler');
  });

  it('switch off: OFF, said large, the switch offered, everything else disabled', () => {
    const html = panel(snap(GESTURE_OS_OFF));
    expect(html).toContain('GESTURES OFF');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('no camera is open and nothing is running');
    expect(html).toContain('no sentence can switch this on');
    for (const id of ['btn-gesture-arm', 'btn-gesture-pause', 'btn-gesture-check']) {
      const tag = tags(html).find((t) => attr(t, 'data-control') === id)!;
      expect(tag, id).toMatch(/\sdisabled=""/);
    }
    // The switch itself is live.
    expect(tags(html).find((t) => attr(t, 'data-hands-only') === 'gesture-switch')!).not.toMatch(/\sdisabled=""/);
    expect(html).toContain('NO CHECK HAS RUN');
    expect(html).toContain('not run: the switch is off');
  });

  it('always shows ten check rows, in order, each with something measured or what it is waiting on', () => {
    for (const phase of PHASES) {
      for (const check of [null, ALL_PASS, ALL_PASS.slice(0, 4)]) {
        const html = panel(snap(on(phase, { check })));
        const rows = tags(html).filter((tag) => attr(tag, 'data-check') !== null);
        expect(rows.map((tag) => attr(tag, 'data-check')), phase).toEqual([...CHECK_ORDER]);
      }
    }
    const filling = panel(snap(on('checking', { check: ALL_PASS.slice(0, 4) })));
    expect(filling).toContain('4 OF 10 PASS · 6 NOT MEASURED');
    expect(filling).toContain('figure 4');
    expect(filling).toContain('measuring');
    expect(panel(snap(on('starting')))).toContain('waiting for the daemon');
  });

  it('shows a failing line\'s figure and its instruction in words', () => {
    const check: CheckLine[] = ALL_PASS.map((line): CheckLine => (line.id === 'camera-link' ? { ...line, state: 'fail', value: 'no Orbbec camera opened; 14 devices on the bus', say: 'Camera not found' } : line));
    const html = panel(snap(on('fault', { check, say: 'Camera not found' })));
    expect(html).toContain('no Orbbec camera opened; 14 devices on the bus');
    expect(html).toContain('Camera not found');
    expect(html).toContain('9 OF 10 PASS · 1 FAILED');
    expect(tags(html).find((tag) => attr(tag, 'data-check') === 'camera-link')!).toContain('data-state="fail"');
    // The daemon was never installed: main's sentence is shown as it was said.
    expect(panel(snap(on('fault', { daemon: null, say: 'Run: npm run gesture:install' })))).toContain('Run: npm run gesture:install');
  });

  it('never draws a tick beside a pass that brought no figure', () => {
    const check: CheckLine[] = ALL_PASS.map((line): CheckLine => (line.id === 'model' ? { ...line, value: '' } : line));
    const html = panel(snap(on('paused', { check })));
    const row = tags(html).find((tag) => attr(tag, 'data-check') === 'model')!;
    expect(row).toContain('data-state="unproven"');
    expect(html).toContain('a pass was reported with no figure');
    expect(html).toContain('9 OF 10 PASS · 1 UNPROVEN');
    // Nine ticks on the page, not ten.
    expect(html.match(/aria-label="pass"/g)?.length).toBe(9);
    expect(html.match(/aria-label="not proven"/g)?.length).toBe(1);
  });

  it('names what is missing: the daemon, the camera, the injector; and warns when SkynetOS is elevated', () => {
    const device = { name: 'Orbbec Gemini 335', serial: 'x', firmware: '1.4.60', usb: 'usb3' as const };
    const daemon = { source: 'orbbec' as const, device, model: null, fps: 60, dropped: 0, pipelineMsP95: 2 };
    const problems = (s: GestureOsStatus): (string | null)[] => tags(panel(snap(s))).map((tag) => attr(tag, 'data-problem')).filter((id) => id !== null);

    expect(problems(on('fault', { daemon: null }))).toEqual(['daemon-down']);
    expect(panel(snap(on('fault', { daemon: null })))).toContain('npm run gesture:install');
    expect(problems(on('fault', { daemon: { ...daemon, device: null } }))).toEqual(['camera-missing']);
    expect(panel(snap(on('fault', { daemon: { ...daemon, device: null } })))).toContain('CAMERA NOT FOUND');
    expect(problems(on('paused', { daemon, injector: null }))).toEqual(['injector-down']);
    expect(panel(snap(on('paused', { daemon, injector: null })))).toContain('THE INJECTOR IS NOT ANSWERING');
    expect(problems(on('armed', { daemon }))).toEqual([]);

    const elevated = panel(snap(on('paused', { daemon, elevated: true })));
    expect(elevated).toContain('SKYNETOS IS RUNNING AS ADMINISTRATOR');
    expect(panel(snap(on('paused', { daemon })))).not.toContain('ADMINISTRATOR');
    // Reported with the switch off too: it is true whether or not gestures are on.
    expect(panel(snap(status({ elevated: true })))).toContain('SKYNETOS IS RUNNING AS ADMINISTRATOR');
  });

  it('gives every fault main can name its own state: its name, what is missing, the one thing to do', () => {
    expect(FAULTS.length).toBeGreaterThanOrEqual(7);
    for (const fault of FAULTS) {
      const html = panel(snap(on('fault', { fault })));
      const own = tags(html).filter((tag) => attr(tag, 'data-fault') !== null);
      // One state, the fault's own, drawn large.
      expect(own.map((tag) => attr(tag, 'data-fault')), fault).toEqual([fault]);
      expect(own[0]!, fault).toMatch(/class="holo-gest-problem gt-fault named"/);
      const words = FAULT_WORDS[fault];
      const block = new RegExp(`<li[^>]*data-fault="${fault}"[^>]*>([\\s\\S]*?)</li>`).exec(html)![1]!;
      expect(block, fault).toContain(words.title);
      expect(block, fault).toContain(`${words.missing}.`);
      // The one thing to do, labelled, exactly as written.
      expect(block, fault).toContain(`<span class="holo-gest-fix-do">DO THIS</span>${words.fix}`);
      expect(block.match(/holo-gest-fix-do/g)?.length, fault).toBe(1);
      // Nothing may be armed in a fault, whichever it is.
      expect(tags(html).find((t) => attr(t, 'data-control') === 'btn-gesture-arm')!, fault).toMatch(/\sdisabled=""/);
    }
    expect(panel(snap(on('fault', { fault: 'not-installed' })))).toContain('Run: npm run gesture:install');
    expect(panel(snap(on('fault', { fault: 'camera-missing' })))).toContain('Plug the camera into a rear USB 3 port');
    // Main's own sentence follows the designed state: it names the particulars.
    const said = panel(snap(on('fault', { fault: 'no-stop-key', stopKey: null, say: 'The emergency stop key Control+Alt+Backspace could not be registered.' })));
    expect(said.indexOf('NO STOP KEY')).toBeGreaterThan(0);
    expect(said.indexOf('could not be registered')).toBeGreaterThan(said.indexOf('NO STOP KEY'));
    // No fault, no such state.
    expect(panel(snap(on('paused')))).not.toContain('data-fault');
  });

  it('a stop key Windows refused is a fault on the page, never "not reported", and ARM is dead', () => {
    for (const phase of PHASES.filter((p) => p !== 'off')) {
      const html = panel(snap(on(phase, { stopKey: null })));
      expect(tags(html).map((tag) => attr(tag, 'data-fault')).filter((id) => id !== null), phase).toEqual(['no-stop-key']);
      expect(html, phase).toContain('NO STOP KEY');
      expect(html, phase).toContain('NONE: WINDOWS REFUSED IT · NOTHING ARMS');
      expect(html, phase).not.toMatch(/NOT REPORTED/);
      expect(tags(html).find((t) => attr(t, 'data-control') === 'btn-gesture-arm')!, phase).toMatch(/\sdisabled=""/);
    }
    const arm = tags(panel(snap(on('paused', { stopKey: null })))).find((t) => attr(t, 'data-control') === 'btn-gesture-arm')!;
    expect(attr(arm, 'title')).toMatch(/^It cannot arm without a stop key\./);
    // With the switch off there is no key and no fault.
    const off = panel(snap(GESTURE_OS_OFF));
    expect(off).not.toContain('data-fault');
    expect(off).toContain('REGISTERED WHEN SWITCHED ON');
    // The indicator says it too.
    expect(indicator(on('paused', { stopKey: null, indicator: { state: 'paused', reason: 'startup' } }))).toContain(FAULT_WORDS['no-stop-key'].brief);
  });

  it('a daemon that never said ready is one fault on the page, not three (2026-12-05)', () => {
    // What main published on William's machine: the daemon's fault, and everything it took down with it.
    const html = panel(snap(on('fault', {
      fault: 'not-starting', daemon: null, injector: null, stopKey: null,
      say: 'The gesture daemon did not start: it printed no ready line within 20 seconds.'
    })));
    expect(tags(html).map((tag) => attr(tag, 'data-fault')).filter((id) => id !== null)).toEqual(['not-starting']);
    expect(html).toContain(FAULT_WORDS['not-starting'].title);
    expect(html).not.toContain(FAULT_WORDS['no-stop-key'].title);
    expect(html).not.toContain('WINDOWS REFUSED');
    expect(html).not.toContain('THE INJECTOR IS NOT ANSWERING');
    expect(html).toContain('LET GO WITH THE FAULT');
  });

  it('shows the live figures, and "camera only" when there is no watch', () => {
    const daemon = {
      source: 'orbbec' as const, device: { name: 'Orbbec Gemini 335', serial: 'x', firmware: '1.4.60', usb: 'usb3' as const },
      model: { name: 'mediapipe-hand-landmarker', runtime: 'gpu' as const, warm_ms: 41.7 }, fps: 59.8, dropped: 0, pipelineMsP95: 2.6
    };
    const html = panel(snap(on('armed', { daemon, decideMs: { p50: 0.4, p95: 1.2 }, watch: null })));
    for (const text of ['59.8 FPS', 'mediapipe-hand-landmarker ON THE GPU', '0.4 / 1.2 MS P50 / P95 IN MAIN', 'CAMERA ONLY', 'STOP KEY', 'CTRL + ALT + BACKSPACE · WORKS IN ANY WINDOW']) expect(html, text).toContain(text);
    expect(html).not.toMatch(/NOT REPORTED/);
    const watched = panel(snap(on('armed', { daemon, watch: { rateHz: 99.9, delayMs: 15.8, battery: 72 } })));
    expect(watched).toContain('99.9 HZ · 16 MS BEHIND · BATTERY 72%');
    const figures = tags(html).map((tag) => attr(tag, 'data-figure')).filter((id) => id !== null);
    expect(figures).toEqual(['camera', 'frames', 'model', 'decide', 'watch', 'input', 'stop-key']);
  });

  it('shows what main said when it refused, and says ARMED on the button only when it is', () => {
    const refused = panel(snap(GESTURE_OS_OFF, { message: { text: 'Gesture control of the desktop is not built into this version yet.', tone: 'fault' } }));
    expect(refused).toContain('role="alert"');
    expect(refused).toContain('not built into this version yet');
    expect(panel(snap(on('armed')))).toContain('ARMED ●');
    for (const phase of PHASES.filter((p) => p !== 'armed')) expect(panel(snap(on(phase))), phase).not.toContain('ARMED ●');
    // ARM is live from PAUSED only.
    for (const phase of PHASES) {
      const arm = tags(panel(snap(on(phase)))).find((t) => attr(t, 'data-control') === 'btn-gesture-arm')!;
      expect(/\sdisabled=""/.test(arm), phase).toBe(phase !== 'paused');
    }
  });

  it('has a keyboard path to every control: each one is a real button', () => {
    for (const phase of PHASES) {
      const html = panel(snap(on(phase)));
      const interactive = tags(html).filter((tag) => /data-control=|data-hands-only=|aria-label="Close the panel"/.test(tag));
      expect(interactive.length, phase).toBe(phase === 'stopped' ? 6 : 5);
      for (const tag of interactive) {
        expect(tag.startsWith('<button type="button"'), tag).toBe(true);
        expect(tag, tag).not.toMatch(/tabindex="-1"/);
        // Every one says what it does, or why it will not.
        if (!/aria-label=/.test(tag)) expect((attr(tag, 'title') ?? '').length, tag).toBeGreaterThan(5);
      }
      // Nothing clickable that is not a button.
      expect(html, phase).not.toMatch(/role="button"|<a\s/);
    }
  });
});

describe('the gesture indicator', () => {
  it('is not on the page while the switch is off, and is for every phase once it is on', () => {
    expect(indicator(null)).toBe('');
    expect(indicator(GESTURE_OS_OFF)).toBe('');
    for (const phase of PHASES.filter((p) => p !== 'off')) expect(indicator(on(phase)), phase).toContain('data-control="gesture-indicator"');
  });

  it('shows the state, the reason and what is held', () => {
    const html = indicator(on('armed', { indicator: { state: 'present', reason: 'keyboard' } }));
    expect(html).toContain('HANDS SEEN');
    expect(html).toContain('over the keyboard, typing never clicks');
    expect(html).toContain('data-drive="ready"');
    const dragging = indicator(on('armed', { indicator: { state: 'dragging', reason: null }, injector: { held: { left: true, right: false, ctrl: false }, blocked: false } }));
    expect(dragging).toContain('DRAGGING');
    expect(dragging).toContain('data-drive="driving"');
    expect(dragging).toMatch(/class="holo-gest-chip held"[^>]*>L</);
    expect(dragging).toMatch(/class="holo-gest-chip"[^>]*>R</);
    expect(dragging).toContain('The left button is held down');
    const silent = indicator(on('armed', { indicator: { state: 'present', reason: 'no-injector' }, injector: null }));
    expect(silent).toContain('data-drive="none"');
    expect(silent.match(/holo-gest-chip unknown/g)?.length).toBe(3);
  });

  it('says whether a hand can move the mouse, in the frame, for every phase', () => {
    const drive = (s: GestureOsStatus): string | null => attr(tags(indicator(s))[0]!, 'data-drive');
    for (const phase of PHASES.filter((p) => p !== 'off')) expect(drive(on(phase)), phase).toBe(phase === 'armed' ? 'ready' : 'none');
    expect(drive(on('armed', { indicator: { state: 'blocked', reason: 'elevated-window' } }))).toBe('none');
    expect(indicator(on('armed', { indicator: { state: 'blocked', reason: 'elevated-window' } }))).toContain('this window runs as administrator; Windows ignores gestures here');
    expect(indicator(on('stopped', { indicator: { state: 'stopped', reason: 'emergency-stop' } }))).toContain('move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot');
    // A hand has the pointer while main still says paused: the indicator says the hand has it.
    expect(drive(on('paused', { indicator: { state: 'engaged', reason: null } }))).toBe('driving');
  });

  it('"gesture mode" was said: OPEN CLOSE OPEN, not amber, and the ring fills only if main reports progress', () => {
    const waiting = on('paused', { indicator: { state: 'paused', reason: 'show-hand' } });
    const html = indicator(waiting);
    expect(html).toContain('>OPEN CLOSE OPEN<');
    expect(html).toContain('data-drive="none"');
    expect(html).toContain('lamp-palm');
    expect(html).toContain('open your hand, close it, open it again; then your hands have the pointer');
    expect(html).not.toMatch(/held still|SHOW ME YOUR HAND|SHOW HAND/);
    // The whole of it is read out even where the window is too narrow to print it.
    const narrow = indicator(waiting, true);
    expect(narrow).toContain('>OPEN TWICE<');
    expect(narrow).toContain('OPEN CLOSE OPEN: open your hand, close it, open it again');
    // Main's status carries no progress through the motion today: the ring is empty, and nothing pretends otherwise.
    expect(html).not.toContain('class="dwell"');
    const held = indicator({ ...waiting, progress: { aperture: null, apertureRate: null, separation: null, showHand: 0.5 } as never });
    expect(/<g class="dwell">((?:<rect[^>]*>(?:<\/rect>)?)+)<\/g>/.exec(held)![1]!.match(/<rect/g)?.length).toBe(20);
    // Over a window that can show an agent's prompt the pointer still moves, so the row stays amber; the word says no press lands.
    const agent = indicator(on('armed', { indicator: { state: 'engaged', reason: 'agent-surface' } }));
    expect(agent).toContain('>NOT HERE<');
    expect(agent).toContain('data-drive="driving"');
    expect(agent).toContain('hands do not press here');
  });

  it('is announced once per state, by one polite live region', () => {
    const html = indicator(on('armed', { indicator: { state: 'engaged', reason: null } }));
    expect(html.match(/aria-live="polite"/g)?.length).toBe(1);
    expect(html).toContain('ENGAGED: the pointer follows your palm. A hand has the pointer.');
  });

  it('draws the aperture only while the machine is running, and never in a narrow window', () => {
    const armed = on('armed', { indicator: { state: 'engaged', reason: null }, progress: { aperture: 0.31, apertureRate: -0.4, separation: null } });
    expect(indicator(armed)).toContain('holo-gest-trace');
    expect(indicator(armed)).toContain('>0.31<');
    expect(indicator(armed, true)).not.toContain('holo-gest-trace');
    expect(indicator(on('paused', { progress: { aperture: 0.31, apertureRate: 0, separation: null } }))).not.toContain('holo-gest-trace');
    // No reading: a dot, not a number.
    expect(indicator(on('armed', { progress: { aperture: null, apertureRate: null, separation: null } }))).toContain('>·<');
  });

  it('draws the two pinch thresholds in force across the trace, and none when main has not said', () => {
    const armed = on('armed', { indicator: { state: 'engaged', reason: null }, progress: { aperture: 0.31, apertureRate: -0.4, separation: null } });
    const html = indicator(armed);
    // Contact: one solid line, the full width, on the row 0.15 lands on. Release: a broken line on 0.25's row.
    expect(html).toContain('<rect class="th-on" x="0" y="12" width="96" height="1">');
    const dashes = /<g class="th-off">((?:<rect[^>]*>(?:<\/rect>)?)+)<\/g>/.exec(html)![1]!;
    expect(dashes.match(/<rect/g)?.length).toBe(24);
    expect(dashes.match(/y="8"/g)?.length).toBe(24);
    expect(dashes).toContain('x="0" y="8" width="2" height="1"');
    expect(dashes).toContain('x="92" y="8" width="2" height="1"');
    expect(html).toContain('the button goes down below 0.15');
    expect(html).toContain('it comes up above 0.25');
    // A calibration moves them.
    expect(indicator({ ...armed, pinch: { on: 0.1, off: 0.3 } })).toContain('<rect class="th-on" x="0" y="14" width="96" height="1">');
    // No thresholds from main: no line, and it says so. Never the defaults.
    const blind = indicator({ ...armed, pinch: null });
    expect(blind).not.toMatch(/th-on|th-off/);
    expect(blind).toContain('Main has not said where the pinch thresholds are');
    expect(indicator({ ...armed, pinch: { on: 0.25, off: 0.15 } })).not.toMatch(/th-on|th-off/);
  });

  it('fills the ring only by a measured dwell', () => {
    const armed = on('armed', { indicator: { state: 'present', reason: 'settling' }, progress: { aperture: 0.3, apertureRate: 0, separation: null } });
    expect(indicator(armed)).not.toContain('class="dwell"');
    const dwelling: GestureOsStatus = { ...armed, progress: { aperture: 0.3, apertureRate: 0, separation: null, dwell: 0.5 } };
    const html = indicator(dwelling);
    // It empties again on the step the click fires, when the machine takes the number away.
    expect(indicator({ ...armed, progress: { aperture: 0.3, apertureRate: 0, separation: null } })).not.toContain('class="dwell"');
    // A whole dwell is the whole ring: forty cells.
    const full = indicator({ ...armed, progress: { aperture: 0.3, apertureRate: 0, separation: null, dwell: 1 } });
    expect(/<g class="dwell">((?:<rect[^>]*>(?:<\/rect>)?)+)<\/g>/.exec(full)![1]!.match(/<rect/g)?.length).toBe(40);
    expect(html).toContain('class="dwell"');
    // Four eighths of a forty-cell ring: twenty cells, no more.
    expect(/<g class="dwell">((?:<rect[^>]*>(?:<\/rect>)?)+)<\/g>/.exec(html)![1]!.match(/<rect/g)?.length).toBe(20);
  });

  it('moves nothing by itself: no inline animation, no transition, no timer in the file', () => {
    const src = readFileSync(join(process.cwd(), 'src/renderer/hologram/GestureIndicator.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(src).not.toMatch(/setInterval|setTimeout|requestAnimationFrame|useEffect|animation|transition/);
    for (const phase of PHASES.filter((p) => p !== 'off')) expect(indicator(on(phase))).not.toMatch(/style="[^"]*(animation|transition)/);
  });

  it('gives every lamp its own shape, so the answer does not rest on colour', () => {
    const lamps: GestureLamp[] = ['empty', 'ring', 'core', 'press', 'pause', 'cross', 'bar', 'dots', 'bang', 'palm'];
    const shapes = lamps.map((lamp) => lampRows(lamp).join('\n'));
    for (const lamp of lamps) {
      expect(lampRows(lamp).length, lamp).toBe(7);
      for (const row of lampRows(lamp)) expect(row, lamp).toMatch(/^[#.]{7}$/);
    }
    expect(new Set(shapes).size).toBe(lamps.length);
  });
});

// ── why it paused (2026-12-05) ───────────────────────────────────────────────────────────────────

describe('a pause he did not ask for says why and when, in the panel and on the indicator', () => {
  const CODES = [...readFileSync(join(process.cwd(), 'packages/shared/gesture-os-status.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').match(/export type GesturePauseCode =([^;]+);/)![1]!.matchAll(/'([a-z-]+)'/g)].map((m) => m[1] as GesturePauseCode);
  // 13:24:05 local time on the day of his session, whatever zone the test runs in.
  const AT = new Date(2026, 11, 5, 13, 24, 5).getTime();
  const pausedBy = (code: GesturePauseCode, over: Partial<NonNullable<GestureOsStatus['pausedBy']>> = {}): GestureOsStatus['pausedBy'] => ({ code, say: `main says why: ${code}`, at: AT, afterHandClick: false, ...over });
  const paused = (code: GesturePauseCode, over: Partial<GestureOsStatus> = {}): GestureOsStatus =>
    on('paused', { indicator: { state: 'paused', reason: 'user' }, pausedBy: pausedBy(code), ...over });

  it('has words for every way out of ARMED the contract names, short enough for one row', () => {
    expect(CODES.length).toBeGreaterThanOrEqual(14);
    expect(Object.keys(PAUSE_WHY).sort()).toEqual([...CODES].sort());
    for (const code of CODES) {
      expect(PAUSE_WHY[code], code).toMatch(/^[A-Z0-9 ]+$/);
      expect(PAUSE_WHY[code].length, code).toBeLessThanOrEqual(20);
    }
    expect(clockTime(AT)).toBe('13:24:05');
    expect(clockTime(Number.NaN)).toBe('?');
  });

  it('every code: the indicator\'s first row is PAUSED: why · time, and it no longer says "you paused it"', () => {
    for (const code of CODES) {
      const s = paused(code);
      const line = `PAUSED: ${PAUSE_WHY[code]} · 13:24:05`;
      expect(pausedLine(s)?.text, code).toBe(line);
      const view = gestureView(s);
      expect(view.paused, code).toBe(line);
      expect(view.detail, code).toBe(PAUSED_DO);
      expect(view.sentence, code).toContain(`main says why: ${code}.`);
      const html = indicator(s);
      expect(html, code).toContain(`data-paused-by="${code}"`);
      expect(html, code).toContain(`<span class="holo-gest-why">${line}</span>`);
      expect(html, code).toContain(PAUSED_DO);
      expect(html, code).not.toContain('you paused it');
      // The panel: the same line, and main's own sentence for it.
      const p = panel(snap(s));
      expect(p, code).toContain(`data-paused-by="${code}"`);
      expect(p, code).toContain(line);
      expect(p, code).toContain(`main says why: ${code}`);
    }
  });

  it('his own PAUSE (no reason in the status) reads as before', () => {
    const own = on('paused', { indicator: { state: 'paused', reason: 'user' } });
    expect(gestureView(own)).toMatchObject({ paused: null });
    expect(gestureView(own).detail).toMatch(/^you paused it/);
    expect(indicator(own)).not.toContain('data-paused-by');
    expect(panel(snap(own))).not.toContain('data-paused-by');
  });

  it('a hand\'s click that most likely did it is said; a hand pressing PAUSE says it once', () => {
    const after = paused('indicator-hidden', { pausedBy: pausedBy('indicator-hidden', { afterHandClick: true }) });
    expect(pausedLine(after)?.text).toBe('PAUSED: JARVIS WINDOW HIDDEN · 13:24:05 · AFTER A HAND CLICK');
    const press = paused('gesture-press', { pausedBy: pausedBy('gesture-press', { afterHandClick: true }) });
    expect(pausedLine(press)?.text).toBe('PAUSED: A HAND PRESSED PAUSE · 13:24:05');
  });

  it('armed, or off, a reason left in the status shows nothing; stopped and in a fault, the panel shows it', () => {
    expect(pausedLine(on('armed', { indicator: { state: 'present', reason: null }, pausedBy: pausedBy('voice') }))).toBeNull();
    expect(indicator(on('armed', { indicator: { state: 'present', reason: null }, pausedBy: pausedBy('voice') }))).not.toContain('data-paused-by');
    expect(pausedLine(status({ pausedBy: pausedBy('voice') }))).toBeNull();

    const stopped = on('stopped', { indicator: { state: 'stopped', reason: 'emergency-stop' }, pausedBy: pausedBy('emergency-stop') });
    expect(panel(snap(stopped))).toContain('STOPPED: THE STOP KEY · 13:24:05');
    // The indicator's STOPPED rows are the stop's own: how to RE-ARM. Not cut short by a second line.
    expect(indicator(stopped)).not.toContain('data-paused-by');
    expect(gestureView(stopped).detail).toBe('move the mouse, then click RE-ARM; the stop key, a voice or a gesture cannot');

    const fault = on('fault', { fault: 'daemon-lost', pausedBy: pausedBy('daemon-lost') });
    expect(panel(snap(fault))).toContain('PAUSED: DAEMON STOPPED · 13:24:05');
  });

  it('the hand wait keeps its own words on the indicator; the panel still says why', () => {
    const waiting = paused('displays-changed', { indicator: { state: 'paused', reason: 'show-hand' } });
    expect(gestureView(waiting).paused).toBeNull();
    expect(indicator(waiting)).not.toContain('data-paused-by');
    expect(panel(snap(waiting))).toContain('PAUSED: DISPLAYS CHANGED · 13:24:05');
  });

  it('main\'s sentence is not said twice when it is already the standing one', () => {
    const s = paused('displays-changed', { say: 'main says why: displays-changed' });
    const p = panel(snap(s));
    // As text on the page (tooltips aside): once.
    expect(p.split('>main says why: displays-changed<').length - 1).toBe(1);
  });

  it('adds no control a voice could press, and never throws on what main sends', () => {
    const p = panel(snap(paused('voice')));
    expect(tags(p).map((tag) => attr(tag, 'data-control')).filter((id) => id !== null)).toEqual(['btn-gesture-arm', 'btn-gesture-pause', 'btn-gesture-check']);
    const junk = [null, 7, 'voice', { code: 'not-a-code', say: 'x', at: AT, afterHandClick: false }, { code: 'voice' }] as unknown as GestureOsStatus['pausedBy'][];
    for (const by of junk) {
      const s = on('paused', { indicator: { state: 'paused', reason: 'user' }, pausedBy: by });
      expect(() => pausedLine(s)).not.toThrow();
      expect(() => indicator(s)).not.toThrow();
      expect(() => panel(snap(s))).not.toThrow();
    }
    // A code with no stamp still says why, with "?" for when.
    expect(pausedLine(on('paused', { pausedBy: { code: 'voice' } as never }))?.text).toBe('PAUSED: A SENTENCE · ?');
  });
});

// ── 2026-12-05: whose act took the Workbench's globe out, as the JARVIS window tells main ─────────

describe('the way out of the Workbench is a person\'s only when the browser vouches for it', () => {
  const read = (file: string): string => readFileSync(join(process.cwd(), file), 'utf8');
  const rendererFiles = (): string[] => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(name)) files.push(full);
      }
    };
    walk(join(process.cwd(), 'src/renderer'));
    return files;
  };
  const naming = (pattern: RegExp): string[] => rendererFiles().filter((file) => pattern.test(readFileSync(file, 'utf8')))
    .map((file) => file.replace(/\\/g, '/').replace(/^.*\/src\/renderer\//, ''));

  it('main is told "a person\'s press" from one place, the store, and the store is asked from one place, the page\'s onOut', () => {
    expect(naming(/OUT_BY_HAND|workbench-out'/)).toEqual(['hologram/gestureOs.ts']);
    const store = read('src/renderer/hologram/gestureOs.ts');
    expect(store).toMatch(/out: \(by: 'hand' \| 'sentence'\): Promise<GestureOsReply \| null> => ask\('arm', \(b\) => b\.resume\(by === 'hand' \? OUT_BY_HAND : OUT_BY_SENTENCE\)\)/);
    // The sentence's api is still handed a resume with NOTHING: words never say OUT_BY_HAND.
    expect(store).toMatch(/resume: \(\) => b\.resume\(\), pause: \(\) => b\.pause\(PAUSE_BY_SENTENCE\), check: b\.check \}/);
    expect(naming(/gestureOs\.out\(/)).toEqual(['ui/HologramApp.tsx']);
    const page = read('src/renderer/ui/HologramApp.tsx');
    expect(page.match(/gestureOs\.out\(/g)?.length).toBe(1);
    expect(page).toMatch(/onOut: \(by\) => \{ void gestureOs\.out\(by\)/);
  });

  it('OUT, Esc and F11 say "hand" only for a trusted event; a sentence, the palette or main says "sentence"', () => {
    const page = read('src/renderer/ui/HologramApp.tsx');
    expect(page).toContain("onClick={(event) => bench.toggle(event.nativeEvent.isTrusted ? 'hand' : 'sentence')}");
    expect(page).toContain("benchOutBy(event.isTrusted ? 'hand' : 'sentence');\n      try { halt(); } finally { benchEscape(); }");
    expect(page).toContain("if (effect.on) void goInside(); else comeOut('sentence');");
    const bench = read('src/renderer/hologram/useWorkbench.ts');
    expect(bench).toContain("else if (action.kind === 'leave') comeOut(event.isTrusted ? 'hand' : 'sentence');");
    // Nowhere does the page or the Workbench say 'hand' without asking the event first.
    for (const [file, source] of [['HologramApp', page], ['useWorkbench', bench]] as const) {
      const said = [...source.matchAll(/(?:toggle|comeOut|benchOutBy|markOut)\('hand'\)/g)];
      expect(said, file).toEqual([]);
    }
  });

  it('main hears whose it was only after the globe is out and the window is back, and only for a way out someone chose', () => {
    const bench = read('src/renderer/hologram/useWorkbench.ts');
    const back = bench.slice(bench.indexOf('const putBack = useCallback'), bench.indexOf('const takeSound = useCallback'));
    expect(back.indexOf('onOutRef.current?.(by)')).toBeGreaterThan(back.indexOf('ask({ on: false })'));
    expect(back).toContain('if (by) onOutRef.current?.(by);');
    // Going in (or turning back) forgets a way out under way; an Escape that only closed the options ring leaves no mark.
    const going = bench.slice(bench.indexOf('const goInside = useCallback'), bench.indexOf('const cycleSound = useCallback'));
    expect(going).toContain('leaveBy.current = null;');
    expect(bench).toMatch(/outMark\.current = by;\s+queueMicrotask\(\(\) => \{ outMark\.current = null; \}\);/);
  });
});
