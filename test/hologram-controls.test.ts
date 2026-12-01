import { describe, expect, it } from 'vitest';
import { HANDS_ONLY_CONTROLS, HOLOGRAM_CONTROLS, HOLOGRAM_DROPDOWNS, HOLOGRAM_PANELS, describeControl, isHologramControlId, type HologramControl } from '../packages/shared/hologram-control.js';
import { controlTargets } from '../packages/shared/intent.js';
import { CONTROL_CAPTION_MS, controlEffect, panelForButton } from '../src/renderer/hologram/controls.js';

/**
 * A spoken command presses exactly what a click would (William, 2026-09-26: "every submenu and
 * button should have voice commands preset"). The renderer applies the effect this mapping
 * returns; the mapping itself has no DOM, so it is held here.
 */
describe('controlEffect', () => {
  it('routes every panel and dropdown to state, never to a click', () => {
    for (const panel of HOLOGRAM_PANELS) expect(controlEffect({ op: 'panel', panel })).toEqual({ kind: 'panel', panel });
    for (const name of HOLOGRAM_DROPDOWNS) {
      expect(controlEffect({ op: 'dropdown', name, open: true })).toEqual({ kind: 'dropdown', name, open: true });
      expect(controlEffect({ op: 'dropdown', name, open: false })).toEqual({ kind: 'dropdown', name, open: false });
    }
  });

  it('sets switches by value, so "turn off talkback" is idempotent', () => {
    expect(controlEffect({ op: 'talkback', on: false })).toEqual({ kind: 'toggle', which: 'talkback', on: false });
    expect(controlEffect({ op: 'mic', on: true })).toEqual({ kind: 'toggle', which: 'mic', on: true });
    expect(controlEffect({ op: 'desk', on: true })).toEqual({ kind: 'toggle', which: 'desk', on: true });
    expect(controlEffect({ op: 'dictate', on: true })).toEqual({ kind: 'toggle', which: 'dictate', on: true });
    expect(controlEffect({ op: 'train-action', on: false })).toEqual({ kind: 'toggle', which: 'train-action', on: false });
  });

  it('presses any declared control by id and nothing else', () => {
    for (const id of HOLOGRAM_CONTROLS) expect(controlEffect({ op: 'press', id })).toEqual({ kind: 'press', id });
    expect(isHologramControlId('btn-close')).toBe(true);
    expect(isHologramControlId('btn-format-disk')).toBe(false);
  });

  it('close and shut down go straight to main, and shut down is the JARVIS window, not the machine', () => {
    expect(controlEffect({ op: 'close' })).toEqual({ kind: 'call', channel: 'hologram:close' });
    expect(controlEffect({ op: 'shutdown' })).toEqual({ kind: 'call', channel: 'hologram:shutdown' });
    expect(controlEffect({ op: 'minimise' })).toEqual({ kind: 'call', channel: 'hologram:minimize' });
    expect(describeControl({ op: 'shutdown' })).toBe('SHUTTING DOWN JARVIS VOICE');
  });

  it('knows which buttons open a panel', () => {
    expect(panelForButton('btn-train')).toBe('train');
    expect(panelForButton('btn-desk')).toBe('desk');
    expect(panelForButton('btn-actions')).toBe('actions');
    expect(panelForButton('btn-gesture')).toBe('gesture');
    // ARM, PAUSE and CHECK are in the panel; they do not open one.
    expect(panelForButton('btn-gesture-arm')).toBeNull();
    expect(panelForButton('btn-mic')).toBeNull();
    expect(panelForButton('btn-close')).toBeNull();
  });

  it('captions every op in upper case, briefly', () => {
    const all: HologramControl[] = [
      { op: 'panel', panel: 'train' }, { op: 'dropdown', name: 'profiles', open: true }, { op: 'talkback', on: true },
      { op: 'mic', on: false }, { op: 'desk', on: true }, { op: 'press', id: 'btn-use-voice' }, { op: 'dictate', on: true },
      { op: 'train-action', on: true }, { op: 'minimise' }, { op: 'close' }, { op: 'shutdown' },
      { op: 'gesture', request: 'arm' }, { op: 'gesture', request: 'pause' }, { op: 'gesture', request: 'check' },
      { op: 'workbench', on: true }, { op: 'workbench', on: false }
    ];
    for (const c of all) {
      const line = describeControl(c);
      expect(line).toBe(line.toUpperCase());
      expect(line.length).toBeGreaterThan(2);
    }
    expect(CONTROL_CAPTION_MS).toBe(1200);
  });
});

/**
 * Gesture control of the desktop (2026-11-29, docs/13 § Safety). A sentence may ask for ARM, PAUSE
 * and the systems CHECK. It may not move the switch (`gesture.os.enabled`, S5) and may not clear an
 * emergency stop (RE-ARM, S3). This is the control-id half of that promise; the element half (no
 * `data-control`, a click the browser vouches for) is in test/gesture-panel.test.ts, and the grammar
 * half in test/intent-gesture.test.ts.
 */
describe('the gesture switch and RE-ARM are not voice-pressable', () => {
  /** Every control op there is: adding one to the union fails the typecheck in `controlEffect` until it is handled. */
  const EVERY_OP: HologramControl[] = [
    ...HOLOGRAM_PANELS.map((panel): HologramControl => ({ op: 'panel', panel })),
    ...HOLOGRAM_DROPDOWNS.flatMap((name): HologramControl[] => [{ op: 'dropdown', name, open: true }, { op: 'dropdown', name, open: false }]),
    ...[true, false].flatMap((on): HologramControl[] => [{ op: 'talkback', on }, { op: 'mic', on }, { op: 'desk', on }, { op: 'dictate', on }, { op: 'train-action', on }]),
    ...HOLOGRAM_CONTROLS.map((id): HologramControl => ({ op: 'press', id })),
    { op: 'gesture', request: 'arm' }, { op: 'gesture', request: 'pause' }, { op: 'gesture', request: 'check' },
    { op: 'gesture', request: 'arm', switchWords: true }, { op: 'gesture', request: 'pause', switchWords: true },
    { op: 'minimise' }, { op: 'close' }, { op: 'shutdown' },
    // 2026-11-30, the Workbench (docs/14): a view of this window, set by value.
    { op: 'workbench', on: true }, { op: 'workbench', on: false }
  ];

  it('neither has an id a voice could press', () => {
    expect([...HANDS_ONLY_CONTROLS]).toEqual(['gesture-switch', 'gesture-rearm']);
    for (const name of HANDS_ONLY_CONTROLS) {
      expect(HOLOGRAM_CONTROLS as readonly string[]).not.toContain(name);
      expect(isHologramControlId(name)).toBe(false);
      expect(isHologramControlId(`btn-${name}`)).toBe(false);
    }
    for (const guess of ['btn-gesture-rearm', 'btn-rearm', 'btn-re-arm', 'rearm', 'btn-gesture-switch', 'btn-gesture-enable', 'btn-gesture-on', 'btn-gesture-off', 'gesture-switch', 'gesture-rearm']) {
      expect(isHologramControlId(guess), guess).toBe(false);
    }
    // The gesture ids there ARE: the panel's button, ARM, PAUSE, CHECK. Four, and no fifth.
    expect(HOLOGRAM_CONTROLS.filter((id) => id.includes('gesture'))).toEqual(['btn-gesture', 'btn-gesture-arm', 'btn-gesture-pause', 'btn-gesture-check']);
  });

  it('no control op reaches either: not by its effect, not by the ids it targets', () => {
    for (const control of EVERY_OP) {
      const effect = controlEffect(control);
      const targets = controlTargets(control) as readonly string[];
      for (const name of HANDS_ONLY_CONTROLS) {
        expect(targets, JSON.stringify(control)).not.toContain(name);
        expect(JSON.stringify(effect), JSON.stringify(control)).not.toContain(name);
      }
      // No effect names the channel that flips the switch or the one that re-arms.
      expect(JSON.stringify(effect), JSON.stringify(control)).not.toMatch(/setEnabled|rearm|gestureOs/);
      for (const id of targets) expect(isHologramControlId(id), id).toBe(true);
    }
  });

  it('the gesture op has three requests and its effect carries nothing else', () => {
    expect(controlEffect({ op: 'gesture', request: 'arm' })).toEqual({ kind: 'gesture', request: 'arm', switchWords: false });
    expect(controlEffect({ op: 'gesture', request: 'pause', switchWords: true })).toEqual({ kind: 'gesture', request: 'pause', switchWords: true });
    expect(controlEffect({ op: 'gesture', request: 'check' })).toEqual({ kind: 'gesture', request: 'check', switchWords: false });
    // Unlike DESK, whose switch a sentence CAN set by value, there is no gesture toggle to set.
    expect(controlEffect({ op: 'desk', on: true })).toEqual({ kind: 'toggle', which: 'desk', on: true });
    for (const control of EVERY_OP) {
      const effect = controlEffect(control);
      if (effect.kind === 'toggle') expect(['talkback', 'mic', 'desk', 'dictate', 'train-action']).toContain(effect.which);
    }
  });
});
