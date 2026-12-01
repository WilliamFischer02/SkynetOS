/**
 * Dictation's share of the automation lock (docs/07 § Gesture control of the desktop: "The switch
 * and RE-ARM are not pressed by automation").
 *
 * `gestureOs:setEnabled(true)` and `gestureOs:rearm` are refused while dictation is doing anything
 * and for two seconds after (`dictationRecent(2000)`, read by index.ts `automationRecent`). A
 * reviewer found the stamp was made when typing STARTED, not when it ended, and that "send it"
 * (bring the target forward, press Enter in it) ran outside a take with nothing stamped at all.
 *
 * Here the REAL services/dictate.ts and services/dictate-target.ts run. Everything they reach for is
 * a fake: no microphone is opened, no PowerShell is started, no key is sent, no window is touched.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  class Child {
    private handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
    readonly stderr = { on: (): void => undefined };
    killed = false;
    on(event: string, cb: (...args: unknown[]) => void): this { (this.handlers[event] ??= []).push(cb); return this; }
    emit(event: string, ...args: unknown[]): void { for (const cb of this.handlers[event] ?? []) cb(...args); }
    kill(): void { this.killed = true; }
  }
  interface Deferred { resolve: (value: unknown) => void; reject: (err: Error) => void }
  return {
    Child,
    /** Every PowerShell that would have typed, in order. Nothing is typed until the test ends one. */
    children: [] as Child[],
    /** Every take the microphone was asked for, in order. */
    takes: [] as Deferred[],
    /** Every time a window was asked to come forward. */
    forwards: [] as Deferred[],
    /** `ownRefusalFor('keys')`: the focus is one of our own windows. */
    refusal: null as string | null,
    heard: 'hello world',
    desktopOn: true,
    windows: [] as { title: string; process: string; h: number }[],
    pressed: [] as unknown[],
    now: 1_000_000
  };
});

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { isReady: () => true, whenReady: () => Promise.resolve(), on: () => undefined },
  globalShortcut: { register: () => true, unregister: () => undefined }
}));
vi.mock('node:child_process', () => {
  const spawn = (): unknown => { const child = new h.Child(); h.children.push(child); return child; };
  return { spawn, default: { spawn } };
});
vi.mock('../src/main/services/voice.js', () => ({
  voiceStatus: () => ({ phase: 'listening' }),
  recordOnce: () => new Promise((resolve, reject) => { h.takes.push({ resolve, reject }); })
}));
vi.mock('../src/main/services/settings.js', () => ({ getSettings: () => ({ voice: { port: 1 }, desktop: { enabled: h.desktopOn } }) }));
vi.mock('../src/main/services/desktop.js', () => ({
  ownRefusalFor: () => h.refusal,
  ensureHelper: () => Promise.resolve(true),
  helperWindows: () => Promise.resolve(h.windows),
  desktopMonitors: () => [],
  findTargetWindow: () => Promise.resolve(null),
  bringForward: () => new Promise((resolve, reject) => { h.forwards.push({ resolve, reject }); })
}));
vi.mock('../src/main/services/hologram-window.js', () => ({ controlHologram: (control: unknown) => { h.pressed.push(control); return { ok: true }; } }));
vi.mock('../src/main/services/speech.js', () => ({ say: () => Promise.resolve({ ok: true }) }));

import { dictateStatus, dictationRecent, toggleDictation, typeText, whileDictationActs } from '../src/main/services/dictate.js';
import { dictateSetTarget, dictateTarget, setDictateTargetWindow } from '../src/main/services/dictate-target.js';

const LOCK_MS = 2000;
const NOTEPAD = { title: 'Untitled - Notepad', process: 'notepad.exe', h: 77 };
const WAV = new Uint8Array(400);

vi.spyOn(Date, 'now').mockImplementation(() => h.now);
vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ text: h.heard }) }));
const quiet = vi.spyOn(console, 'log').mockImplementation(() => undefined);
afterAll(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); quiet.mockRestore(); });

const pass = (ms: number): void => { h.now += ms; };
const locked = (): boolean => dictationRecent(LOCK_MS);
/** Let every promise that can move, move. */
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise<void>((done) => setImmediate(done)); };
const lastChild = (): InstanceType<typeof h.Child> => { const child = h.children[h.children.length - 1]; if (!child) throw new Error('nothing was typed'); return child; };
const lastTake = (): { resolve: (value: unknown) => void; reject: (err: Error) => void } => { const take = h.takes[h.takes.length - 1]; if (!take) throw new Error('no take was asked for'); return take; };
/** The lock holds until exactly two seconds after now, and not a moment longer. */
const holdsForTwoSeconds = (): void => {
  expect(locked()).toBe(true);
  pass(LOCK_MS - 1);
  expect(locked()).toBe(true);
  pass(2);
  expect(locked()).toBe(false);
};

beforeEach(async () => {
  await dictateSetTarget({ op: 'clear' });
  h.children.length = 0;
  h.takes.length = 0;
  h.forwards.length = 0;
  h.pressed.length = 0;
  h.refusal = null;
  h.heard = 'hello world';
  h.desktopOn = true;
  h.windows = [NOTEPAD];
  // Long after anything the test before did.
  pass(600_000);
  expect(dictateStatus().phase).toBe('idle');
  expect(locked()).toBe(false);
});

describe('typing: the two seconds are counted from the LAST key, and the lock holds while keys are going out', () => {
  it('holds for as long as PowerShell takes, then two seconds more', async () => {
    const typing = typeText('a sentence that takes a while ');
    expect(h.children).toHaveLength(1);
    expect(locked()).toBe(true);
    // Five seconds on and it is still typing: stamped at the start alone, the lock would have gone at two.
    pass(5000);
    expect(locked()).toBe(true);
    pass(20_000);
    expect(locked()).toBe(true);
    lastChild().emit('exit', 0);
    await typing;
    holdsForTwoSeconds();
  });

  it('the same when PowerShell could not be started, and when two are typing at once', async () => {
    const first = typeText('one ');
    const second = typeText('two ');
    expect(h.children).toHaveLength(2);
    pass(4000);
    h.children[0]!.emit('error', new Error('spawn powershell.exe ENOENT'));
    await first;
    // One has ended and the other has not: still locked, however long.
    pass(4000);
    expect(locked()).toBe(true);
    h.children[1]!.emit('exit', 0);
    // An exit reported twice gives the count back once.
    h.children[1]!.emit('exit', 0);
    await second;
    holdsForTwoSeconds();
  });

  it('a take that was NOT typed, because the focus was a window of our own, is an attempt and is stamped', async () => {
    h.refusal = 'SkynetOS does not type into its own windows.';
    await typeText('launch ');
    expect(h.children).toHaveLength(0);
    holdsForTwoSeconds();
  });

  it('nothing to type is nothing done', async () => {
    await typeText('');
    expect(h.children).toHaveLength(0);
    expect(locked()).toBe(false);
  });
});

describe('a dictation: locked while it runs, and for two seconds after the END of its last take, typed or not', () => {
  it('a take that is typed, then a take of silence: counted from when the silence ended it, not from the typing', async () => {
    toggleDictation();
    await settle();
    expect(dictateStatus().phase).toBe('listening');
    expect(h.takes).toHaveLength(1);
    pass(5000);
    expect(locked()).toBe(true);
    lastTake().resolve({ reason: 'done', wav: WAV });
    await settle();
    // Heard, transcribed, and being typed.
    expect(dictateStatus()).toMatchObject({ phase: 'typing', lastText: 'hello world' });
    expect(h.children).toHaveLength(1);
    pass(1000);
    lastChild().emit('exit', 0);
    await settle();
    // The next take is open. Fifteen seconds of it, and nobody speaks.
    expect(dictateStatus()).toMatchObject({ phase: 'listening', typed: 'hello world '.length });
    expect(h.takes).toHaveLength(2);
    pass(15_000);
    expect(locked()).toBe(true);
    lastTake().resolve({ reason: 'silence', wav: null });
    await settle();
    expect(dictateStatus().phase).toBe('idle');
    // The last key went out fifteen seconds ago. The dictation ended NOW.
    holdsForTwoSeconds();
  });

  it('every way a dictation ends is stamped: silence at once, a microphone that fails, a transcript that fails, an exception', async () => {
    const ends: (() => void | Promise<void>)[] = [
      () => lastTake().resolve({ reason: 'silence', wav: null }),
      () => lastTake().resolve({ reason: 'error', error: 'THE MICROPHONE WOULD NOT OPEN' }),
      async () => {
        vi.stubGlobal('fetch', () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }));
        lastTake().resolve({ reason: 'done', wav: WAV });
        await settle();
        vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ text: h.heard }) }));
      },
      () => lastTake().reject(new Error('the capture window was closed'))
    ];
    for (const end of ends) {
      pass(600_000);
      expect(locked()).toBe(false);
      toggleDictation();
      await settle();
      expect(dictateStatus().phase).toBe('listening');
      // Longer than the lock, so nothing but the end of the take can be what holds it afterwards.
      pass(9000);
      expect(locked()).toBe(true);
      await end();
      await settle();
      expect(dictateStatus().phase).toBe('idle');
      expect(h.children).toHaveLength(0);
      holdsForTwoSeconds();
    }
  });

  it('his second press ends it at the take boundary, and that end is stamped', async () => {
    toggleDictation();
    await settle();
    pass(3000);
    toggleDictation();
    expect(dictateStatus().phase).toBe('listening');
    pass(9000);
    h.heard = '';
    lastTake().resolve({ reason: 'done', wav: WAV });
    await settle();
    expect(dictateStatus().phase).toBe('idle');
    expect(h.takes).toHaveLength(1);
    holdsForTwoSeconds();
  });
});

describe('"send it": outside a take, and inside the lock from before the aim until two seconds after the key', () => {
  it('with a target: locked while the window is brought forward, while Enter is pressed, and two seconds more', async () => {
    expect(await setDictateTargetWindow(NOTEPAD as never, 'Notepad')).toBe(true);
    expect(locked()).toBe(false);
    const sending = dictateSetTarget({ op: 'enter' });
    // No take is running: the phase is idle, and it is locked all the same, before anything was typed.
    expect(dictateStatus().phase).toBe('idle');
    expect(locked()).toBe(true);
    await settle();
    expect(h.forwards).toHaveLength(1);
    expect(h.children).toHaveLength(0);
    // The window takes three seconds to come forward.
    pass(3000);
    expect(locked()).toBe(true);
    h.forwards[0]!.resolve({ ok: true });
    await settle();
    // Enter is on its way, and PowerShell takes three more.
    expect(h.children).toHaveLength(1);
    pass(3000);
    expect(locked()).toBe(true);
    lastChild().emit('exit', 0);
    expect(await sending).toMatchObject({ ok: true, said: 'Sent, in Notepad.' });
    holdsForTwoSeconds();
  });

  it('a target that could not be brought forward: no Enter anywhere, and the attempt is stamped', async () => {
    await setDictateTargetWindow(NOTEPAD as never, 'Notepad');
    const sending = dictateSetTarget({ op: 'enter' });
    await settle();
    pass(4000);
    h.forwards[0]!.resolve({ ok: false, message: 'WINDOWS REFUSED' });
    expect(await sending).toMatchObject({ ok: false });
    expect(h.children).toHaveLength(0);
    holdsForTwoSeconds();
  });

  it('an aim that throws gives the lock back: it is not left held for ever', async () => {
    await setDictateTargetWindow(NOTEPAD as never, 'Notepad');
    const sending = dictateSetTarget({ op: 'enter' });
    await settle();
    pass(2500);
    expect(locked()).toBe(true);
    h.forwards[0]!.reject(new Error('the helper went away'));
    await expect(sending).rejects.toThrow('the helper went away');
    holdsForTwoSeconds();
  });

  it('a target that has closed, and desktop control switched off: nothing is pressed, the target is cleared, the attempt is stamped', async () => {
    await setDictateTargetWindow(NOTEPAD as never, 'Notepad');
    h.windows = [];
    expect(await dictateSetTarget({ op: 'enter' })).toMatchObject({ ok: false });
    expect(dictateTarget()).toBeNull();
    expect(h.children).toHaveLength(0);
    holdsForTwoSeconds();
    pass(600_000);
    h.windows = [NOTEPAD];
    await setDictateTargetWindow(NOTEPAD as never, 'Notepad');
    h.desktopOn = false;
    expect(await dictateSetTarget({ op: 'enter' })).toMatchObject({ ok: false });
    expect(h.forwards).toHaveLength(0);
    expect(h.children).toHaveLength(0);
    holdsForTwoSeconds();
  });

  it('with no target it presses the JARVIS window\'s own SEND, and that is stamped too', async () => {
    expect(await dictateSetTarget({ op: 'enter' })).toMatchObject({ ok: true, said: 'Sent.' });
    expect(h.pressed).toEqual([{ op: 'press', id: 'btn-send' }]);
    expect(h.children).toHaveLength(0);
    holdsForTwoSeconds();
  });

  it('asking where dictation types, or clearing the target, presses nothing and locks nothing', async () => {
    await setDictateTargetWindow(NOTEPAD as never, 'Notepad');
    expect(await dictateSetTarget({ op: 'status' })).toMatchObject({ ok: true });
    expect(await dictateSetTarget({ op: 'clear' })).toMatchObject({ ok: true });
    expect(locked()).toBe(false);
  });
});

describe('the bracket itself', () => {
  it('holds from before the work begins until two seconds after it ends, nested or failed', async () => {
    let release: () => void = () => undefined;
    const outer = whileDictationActs(() => new Promise<void>((done) => { release = done; }));
    const inner = whileDictationActs(() => 'done at once');
    expect(await inner).toBe('done at once');
    pass(30_000);
    expect(locked()).toBe(true);
    release();
    await outer;
    holdsForTwoSeconds();
    pass(600_000);
    await expect(whileDictationActs(() => { throw new Error('no'); })).rejects.toThrow('no');
    holdsForTwoSeconds();
  });
});
