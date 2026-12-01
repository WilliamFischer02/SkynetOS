import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONFIRM_KINDS,
  CONFIRM_MAX_HEIGHT,
  CONFIRM_MIN_HEIGHT,
  answerIndex,
  confirmHash,
  confirmHeightFor,
  decodeConfirm,
  encodeConfirm,
  normaliseConfirm,
  questionOwner,
  type QuestionSurface
} from '../packages/shared/confirm.js';
import {
  AGENT_METHODS,
  CHANNELS,
  CONFIRM_ALLOWED,
  HOLOGRAM_ALLOWED,
  REMOTE_METHODS,
  VISION_METHODS,
  VISION_SHARED,
  VOICE_METHODS,
  isConfirmMethod
} from '../packages/shared/ipc.js';

/**
 * docs/07 § Path and execution policy: the confirmation is now a SkynetOS window with the same
 * default (the refusal) and one channel back. Held here so the look can change and the semantics
 * cannot.
 */
describe('the confirm window contract', () => {
  it('has exactly one channel, and it belongs to nobody but the confirm window', () => {
    expect(CONFIRM_ALLOWED).toEqual(['confirm:answer']);
    expect(CHANNELS).toContain('confirm:answer');
    expect(isConfirmMethod('confirm:answer')).toBe(true);
    expect(isConfirmMethod('command:apply')).toBe(false);
    for (const list of [AGENT_METHODS, REMOTE_METHODS, VISION_METHODS, VISION_SHARED, VOICE_METHODS, HOLOGRAM_ALLOWED]) {
      expect(list as readonly string[]).not.toContain('confirm:answer');
    }
  });

  it('round-trips a question through the URL hash unchanged', () => {
    const payload = normaliseConfirm('abc123', {
      title: 'Launch this program?',
      message: 'F3 — Renderer.exe',
      detail: 'C:\\dev\\TruthQuestRetro\\build\\Renderer.exe\n\nNot under any configured dev root. Ünïcode · ✓',
      buttons: ['Open', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      kind: 'launch',
      theme: { maskDark: '#101C26', maskLight: '#182734', signal: '#4FA8D8' }
    });
    const encoded = encodeConfirm(payload);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeConfirm(encoded)).toEqual(payload);
    expect(confirmHash(2, payload)).toBe(`confirm?ui=2&q=${encoded}`);
  });

  it('keeps the refusal as the default whatever the caller wrote', () => {
    const p = normaliseConfirm('x', { title: 't', message: 'm', buttons: ['Delete', 'Cancel'], defaultId: 7, cancelId: 9 });
    expect(p.cancelId).toBe(1);
    expect(p.defaultId).toBe(1);
    // An unknown kind is `info`; a theme with a bad colour is dropped, never half-applied.
    const q = normaliseConfirm('y', { title: 't', message: 'm', buttons: ['OK'], defaultId: 0, cancelId: 0, kind: 'loud' as never, theme: { maskDark: 'red', maskLight: '#000000', signal: '#ffffff' } });
    expect(q.kind).toBe('info');
    expect(q.theme).toBeUndefined();
    expect(CONFIRM_KINDS).toEqual(['launch', 'danger', 'info']);
  });

  it('turns anything but a real button index into the refusal', () => {
    const p = normaliseConfirm('z', { title: 't', message: 'm', buttons: ['Launch', 'Cancel'], defaultId: 1, cancelId: 1 });
    expect(answerIndex(p, 0)).toBe(0);
    expect(answerIndex(p, 1)).toBe(1);
    expect(answerIndex(p, 2)).toBe(1);
    expect(answerIndex(p, -1)).toBe(1);
    expect(answerIndex(p, 0.5)).toBe(1);
    expect(answerIndex(p, 'Launch')).toBe(1);
    expect(answerIndex(p, undefined)).toBe(1);
  });

  it('refuses garbage in the hash rather than showing a half question', () => {
    expect(decodeConfirm('not-base64!!')).toBeNull();
    expect(decodeConfirm(encodeConfirm({ id: 'k', buttons: [], title: '', message: '', defaultId: 0, cancelId: 0 }))?.buttons).toEqual(['OK']);
    const noId = btoa(JSON.stringify({ buttons: ['a'] })).replace(/=+$/, '');
    expect(decodeConfirm(noId)).toBeNull();
  });

  it('sizes the window to the text, within bounds', () => {
    const short = normaliseConfirm('s', { title: 't', message: 'Delete?', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 });
    const long = normaliseConfirm('l', { title: 't', message: 'x'.repeat(600), detail: 'y\n'.repeat(80), buttons: ['Ok'], defaultId: 0, cancelId: 0 });
    expect(confirmHeightFor(short)).toBe(CONFIRM_MIN_HEIGHT);
    expect(confirmHeightFor(long)).toBe(CONFIRM_MAX_HEIGHT);
    const mid = normaliseConfirm('m', { title: 't', message: 'One line', detail: 'a\nb\nc\nd\ne\nf', buttons: ['Ok'], defaultId: 0, cancelId: 0 });
    expect(confirmHeightFor(mid)).toBeGreaterThan(CONFIRM_MIN_HEIGHT);
    expect(confirmHeightFor(mid)).toBeLessThan(CONFIRM_MAX_HEIGHT);
  });
});

/**
 * Where a question opens. William's report on the first live day (2026-12-01): JARVIS-PRIME read
 * NOT RUNNING and START stayed dim. Its node grants `C:/`, so every start asks; the question was
 * modal to the BOARD, which the console keeps hidden, and opened over the hidden board's bounds on
 * another monitor. Nothing in the window he was looking at said a question was waiting.
 */
describe('a question opens over the window he is using', () => {
  const win = (name: string, shown: boolean, focused = false): QuestionSurface<string> => ({ win: name, shown, focused });

  it('HIS CASE: asked for the hidden board, from the console in front: it opens over the console', () => {
    const board = win('board', false);
    expect(questionOwner(board, [win('console', true, true), board])).toEqual({ owner: 'console', raised: false });
  });

  it('CONTROL: the board on screen and asked for is still where it opens, exactly as before', () => {
    const board = win('board', true, true);
    expect(questionOwner(board, [win('console', true), board])).toEqual({ owner: 'board', raised: false });
    // On screen but not in front: still the board, and still not raised (unchanged behaviour).
    const behind = win('board', true, false);
    expect(questionOwner(behind, [win('console', true, true), behind])).toEqual({ owner: 'board', raised: false });
  });

  it('a minimised or hidden window is never the one it opens over', () => {
    // `shown` is "visible and not minimised" (surfaceOf, services/confirm-window.ts).
    const board = win('board', false, true);
    expect(questionOwner(board, [win('console', false, true), board])).toEqual({ owner: null, raised: true });
  });

  it('asked while another program is in front (a spoken start): over the console, and kept on top', () => {
    const board = win('board', false);
    expect(questionOwner(board, [win('console', true, false), board])).toEqual({ owner: 'console', raised: true });
  });

  it('the console is preferred to the board when neither is in front, and the one in front wins', () => {
    expect(questionOwner(null, [win('console', true), win('board', true)])).toEqual({ owner: 'console', raised: true });
    expect(questionOwner(null, [win('console', true), win('board', true, true)])).toEqual({ owner: 'board', raised: false });
  });

  it('with no window on screen at all it opens over none, on top (the tray, a spoken sentence)', () => {
    expect(questionOwner(null, [])).toEqual({ owner: null, raised: true });
    expect(questionOwner(win('board', false), [win('console', false), win('board', false)])).toEqual({ owner: null, raised: true });
  });

  it('the window code asks the rule, and main hands it the console and the board in that order', () => {
    const source = readFileSync(join(process.cwd(), 'src/main/services/confirm-window.ts'), 'utf8');
    // The owner the rule chose is what the window is made over, what the native fallback is given,
    // and whose closing refuses: nothing downstream still uses the window that was asked for.
    expect(source).toMatch(/const \{ owner: parent, raised \} = ownerFor\(asked\);/);
    expect(source).toMatch(/win = createWindow\(parent, raised, payload\);/);
    expect(source).toMatch(/alwaysOnTop: raised \|\| !parent,/);
    expect(source).toMatch(/shown: win\.isVisible\(\) && !win\.isMinimized\(\), focused: win\.isFocused\(\)/);
    for (const stale of ['createWindow(asked', 'nativeFallback(asked', 'asked.once(', 'alwaysOnTop: !parent']) expect(source.includes(stale), stale).toBe(false);
    const main = readFileSync(join(process.cwd(), 'src/main/index.ts'), 'utf8');
    expect(main).toMatch(/setQuestionDesk\(\(\) => \[consoleWindow\(\), boardWindow\(\)\]\);/);
  });

  it('the consent is untouched: the refusal is still the default and the only channel is its own', () => {
    const source = readFileSync(join(process.cwd(), 'src/main/services/confirm-window.ts'), 'utf8');
    expect(source).toMatch(/win\.on\('close', \(\) => settle\(entry, payload\.cancelId\)\);/);
    expect(source).toMatch(/if \(quitting\) return \{ response: payload\.cancelId \};/);
    expect(CONFIRM_ALLOWED).toEqual(['confirm:answer']);
  });
});
