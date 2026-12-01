import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGENT_METHODS,
  CHANNELS,
  CONFIRM_ALLOWED,
  EVENTS,
  GESTURE_OS_METHODS,
  HOLOGRAM_ALLOWED,
  REMOTE_METHODS,
  VISION_METHODS,
  VISION_SHARED,
  VOICE_METHODS,
  WINDOW_METHODS,
  isAgentMethod,
  isGestureOsMethod,
  isRemoteMethod
} from '../packages/shared/ipc.js';
import { GESTURE_OS_CHANNELS, GESTURE_OS_OFF } from '../packages/shared/gesture-os-status.js';
import { DEFAULT_STOP_KEY, gestureOsConfig, resolveGestureHome, stopKeyProblem } from '../packages/shared/gesture-os-settings.js';

/**
 * docs/13-GESTURE.md § Safety, S5: gesture control of the desktop has ONE switch, written only by a
 * user-only channel, the tray, or the file. "An agent cannot switch hands on, and a phone cannot."
 * Held here so a later edit cannot grant a `gestureOs:*` channel to an agent or a phone by accident,
 * in the style of test/jarvis-voice-contract.test.ts.
 */
const NAMED = Object.values(GESTURE_OS_CHANNELS) as readonly string[];
const INVOKED = NAMED.filter((channel) => channel !== GESTURE_OS_CHANNELS.state);
const IN_CHANNELS = (CHANNELS as readonly string[]).filter((channel) => channel.startsWith('gestureOs:'));

describe('gesture control of the desktop: the channel contract (S5)', () => {
  it('declares exactly the seven names of GESTURE_OS_CHANNELS: six invoked, one pushed', () => {
    expect(NAMED).toHaveLength(7);
    expect([...IN_CHANNELS].sort()).toEqual([...INVOKED].sort());
    expect([...(GESTURE_OS_METHODS as readonly string[])].sort()).toEqual([...INVOKED].sort());
    // The status push is an event, and it is not something a window can invoke.
    expect(EVENTS as readonly string[]).toContain(GESTURE_OS_CHANNELS.state);
    expect(CHANNELS as readonly string[]).not.toContain(GESTURE_OS_CHANNELS.state);
    expect((EVENTS as readonly string[]).filter((event) => event.startsWith('gestureOs:'))).toEqual([GESTURE_OS_CHANNELS.state]);
  });

  it('grants none of them to an agent or to a remote device', () => {
    for (const channel of NAMED) {
      expect(AGENT_METHODS as readonly string[]).not.toContain(channel);
      expect(REMOTE_METHODS as readonly string[]).not.toContain(channel);
      expect(isAgentMethod(channel)).toBe(false);
      expect(isRemoteMethod(channel)).toBe(false);
    }
    // And nothing either of those lists holds begins with the prefix, whatever it is called.
    for (const channel of [...(AGENT_METHODS as readonly string[]), ...(REMOTE_METHODS as readonly string[])]) {
      expect(channel.startsWith('gestureOs:')).toBe(false);
    }
  });

  it('lets the JARVIS window call every one, exactly as the DESKTOP switch is', () => {
    for (const channel of INVOKED) {
      expect(HOLOGRAM_ALLOWED as readonly string[]).toContain(channel);
      expect(isGestureOsMethod(channel)).toBe(true);
    }
    expect(HOLOGRAM_ALLOWED as readonly string[]).toContain('desktop:setEnabled');
  });

  it('keeps them away from the vision, voice-capture and confirmation windows', () => {
    for (const channel of NAMED) {
      for (const list of [VISION_METHODS, VISION_SHARED, VOICE_METHODS, CONFIRM_ALLOWED, WINDOW_METHODS] as readonly (readonly string[])[]) {
        expect(list).not.toContain(channel);
      }
    }
  });

  it('checks the sender in main: the board window or the JARVIS window, nobody else with the bridge', () => {
    const source = readFileSync(resolve(__dirname, '../src/main/ipc.ts'), 'utf8');
    expect(source).toMatch(/isGestureOsMethod\(channel\) && event\.sender !== boardWindow\(\)\?\.webContents && !isHologramSender\(event\.sender\)/);
    // Each invoked channel has a handler, and the switch takes a literal `true` and nothing else.
    for (const channel of INVOKED) expect(source).toContain(`'${channel}':`);
    expect(source).toContain("'gestureOs:setEnabled': (on) => setGestureOsEnabled(on === true)");
  });

  it('has no channel that arms without the switch, writes a setting, or re-arms by another name', () => {
    expect([...IN_CHANNELS].sort()).toEqual(['gestureOs:check', 'gestureOs:pause', 'gestureOs:rearm', 'gestureOs:resume', 'gestureOs:setEnabled', 'gestureOs:status']);
    // The stop key, the daemon's home and the source are file-only: no channel names them.
    expect((CHANNELS as readonly string[]).filter((channel) => /stopkey|gestureos:set(?!Enabled)/i.test(channel))).toEqual([]);
  });

  it('gives the tray no channel: its Gesture control item is a main-side call', () => {
    const tray = readFileSync(resolve(__dirname, '../src/main/services/tray.ts'), 'utf8');
    expect(tray).toContain('setGestureOsEnabled(menuItem.checked)');
    // It imports nothing from the IPC layer: the function it calls is the service's own.
    expect(tray).not.toMatch(/ipcMain|from '\.\.\/ipc\.js'|from '@shared\/ipc\.js'/);
    expect(tray).toContain("import { gestureOsStatus, setGestureOsEnabled } from './gesture-os.js'");
    expect((CHANNELS as readonly string[]).filter((channel) => channel.startsWith('tray:'))).toEqual([]);
  });

  it('writes the switch in one place, and the service is its only caller', () => {
    const settings = readFileSync(resolve(__dirname, '../src/main/services/settings.ts'), 'utf8');
    // One function writes `gesture.os`, and it writes `enabled` and nothing else under it.
    expect(settings.match(/os: \{ \.\.\.\(s\.gesture\.os \?\? \{\}\), enabled: on === true \}/g)).toHaveLength(1);
    const service = readFileSync(resolve(__dirname, '../src/main/services/gesture-os.ts'), 'utf8');
    expect(service).toContain("setGestureOsEnabled as writeGestureOsEnabled } from './settings.js'");
    // In the service the file is written from `setEnabled` only: `restore` (the launch) never writes.
    expect(service.match(/deps\.writeEnabled\(/g)).toHaveLength(2);
    expect(service).not.toMatch(/restore\(\)[^}]*writeEnabled/s);
  });

  it('is off by default: the status, and the setting however the file is written', () => {
    expect(GESTURE_OS_OFF).toMatchObject({ enabled: false, phase: 'off' });
    expect(gestureOsConfig(undefined).enabled).toBe(false);
    expect(gestureOsConfig({}).enabled).toBe(false);
    expect(gestureOsConfig({ enabled: true }).enabled).toBe(false); // that is the webcam engine's switch
    for (const almost of ['true', 1, 'on', {}, [], null]) expect(gestureOsConfig({ os: { enabled: almost } }).enabled).toBe(false);
    expect(gestureOsConfig({ os: { enabled: true } }).enabled).toBe(true);
  });

  it('reads the rest of the settings with every field checked', () => {
    const defaults = gestureOsConfig({});
    expect(defaults).toMatchObject({
      stopKey: DEFAULT_STOP_KEY,
      zoomStart: 'palms',
      scrollGrab: false,
      daemon: { home: null, port: 7421, watchPort: 7422, perception: null, source: 'orbbec' },
      watch: { wrist: 'right', buttons: 'body', hapticStrength: null }
    });
    const odd = gestureOsConfig({
      os: { stopKey: 'rm -rf / && calc', zoomStart: 'fists', scrollGrab: 'yes' },
      daemon: { home: '  ', port: 80, watchPort: 70000, perception: 'oracle', source: 'replay:C:/x' },
      watch: { wrist: 'both', buttons: 'up', hapticStrength: 9999 }
    });
    expect(odd).toMatchObject({ ...defaults, watch: { wrist: 'right', buttons: 'body', hapticStrength: 255 } });
    const set = gestureOsConfig({
      os: { stopKey: 'Ctrl+Shift+F12', zoomStart: 'pinch', scrollGrab: true },
      daemon: { home: 'Z:\\SkynetOS\\gesture', port: 7500, watchPort: 7501, perception: 'litert', source: 'synthetic' },
      watch: { wrist: 'left', buttons: 'hand', hapticStrength: 200 }
    });
    expect(set).toMatchObject({
      stopKey: 'Ctrl+Shift+F12', zoomStart: 'pinch', scrollGrab: true,
      daemon: { home: 'Z:\\SkynetOS\\gesture', port: 7500, watchPort: 7501, perception: 'litert', source: 'synthetic' },
      watch: { wrist: 'left', buttons: 'hand', hapticStrength: 200 }
    });
  });

  it('holds the stop key to the one rule that matters: it contains Ctrl (S3)', () => {
    expect(stopKeyProblem(DEFAULT_STOP_KEY)).toBeNull();
    expect(DEFAULT_STOP_KEY).toBe('Control+Alt+Backspace');
    for (const fine of ['Ctrl+Alt+Backspace', 'CommandOrControl+Shift+F12', 'Alt+Control+Q']) expect(stopKeyProblem(fine)).toBeNull();
    for (const bad of ['Alt+Shift+F9', 'F12', 'Shift+Escape']) expect(stopKeyProblem(bad)).toMatch(/Ctrl|chord/);
    // It collides with nothing this repo registers.
    const dictate = readFileSync(resolve(__dirname, '../src/main/services/dictate.ts'), 'utf8');
    expect(dictate).not.toContain(DEFAULT_STOP_KEY);
    expect(dictate).not.toMatch(/Backspace/i);
  });

  it('finds the gesture home: the setting, then the environment, then LOCALAPPDATA', () => {
    expect(resolveGestureHome('Z:\\SkynetOS\\gesture', { SKYNET_GESTURE_HOME: 'D:\\other', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' })).toBe('Z:\\SkynetOS\\gesture');
    expect(resolveGestureHome(null, { SKYNET_GESTURE_HOME: 'D:\\other', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' })).toBe('D:\\other');
    expect(resolveGestureHome(null, { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' })).toBe('C:\\Users\\x\\AppData\\Local/SkynetOS/gesture');
    expect(resolveGestureHome(null, {})).toBe('');
  });
});
