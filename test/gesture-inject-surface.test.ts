/**
 * The injector's reach, held by reading the C# that will be compiled
 * (docs/13-GESTURE.md: "One small process may touch Windows input").
 *
 * What the helper DOES is run for real, in a dry run, by test/gesture-inject-helper.test.ts. What
 * that cannot show is what it is ABLE to do, and what must be true of code that only ever runs
 * against the real Windows: which Win32 functions it binds, that its mouse hook only ever passes
 * events on, that a pipe is never written under the state lock, that the pretend Windows the tests
 * use cannot be switched on outside a dry run, and that PowerShell does nothing but compile the
 * class and call it. A twenty-third function, a second key, or a hook that returns anything but
 * the next hook's answer fails here, so widening what a gesture can reach is always a visible
 * change to this file.
 *
 * The twenty-first and twenty-second (2026-11-30) are WindowFromPoint and GetAncestor: S6 has to
 * judge the window UNDER THE CURSOR, where a press lands, and not only the one in front. They read
 * which window is at a point and its root; nothing is moved, raised, enumerated or typed into.
 *
 * Still twenty-two after the second review (2026-11-30). Privilege is now judged by INTEGRITY
 * LEVEL (TokenIntegrityLevel through the same GetTokenInformation, read out of the buffer with
 * Marshal, no new binding), for the window in front and for the one under the cursor; a press is
 * refused into anything untrusted; and the last ditch asks Windows before it sends.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INJECT_DEADMAN_MS } from '../packages/shared/os-command.js';
import { INJECT_HELPER_CS, injectScript } from '../src/inject/helper.js';
import { OWED_RETRY_MS, REPORT_EVERY_MS } from '../src/inject/wire.js';

const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

/** Everything the injector may ask of Windows. Adding to this list is a decision, not a refactor. */
const ALLOWED: Record<string, string[]> = {
  user32: [
    'SendInput',
    'GetCursorPos',
    'GetSystemMetrics',
    'EnumDisplayMonitors',
    'GetMonitorInfoW',
    'SetProcessDpiAwarenessContext',
    'GetThreadDpiAwarenessContext',
    'GetAwarenessFromDpiAwarenessContext',
    'GetForegroundWindow',
    'GetWindowThreadProcessId',
    'GetClassNameW',
    'WindowFromPoint',
    'GetAncestor',
    'GetAsyncKeyState',
    'SetWindowsHookExW',
    'CallNextHookEx',
    'GetMessageW'
  ],
  kernel32: ['GetModuleHandleW', 'OpenProcess', 'CloseHandle'],
  advapi32: ['OpenProcessToken', 'GetTokenInformation']
};

/** Names that must never appear in the helper, whatever else changes. */
const FORBIDDEN = [
  'SetCursorPos', 'keybd_event', 'mouse_event', 'SetWindowPos', 'MoveWindow', 'SetForegroundWindow', 'ShowWindow', 'PostMessage', 'SendMessage',
  'FindWindow', 'EnumWindows', 'GetWindowText', 'OpenClipboard', 'SetClipboardData', 'ShellExecute', 'CreateProcess', 'Process.Start',
  'WriteProcessMemory', 'InjectSyntheticPointerInput', 'UnhookWindowsHookEx', 'KEYEVENTF_UNICODE', 'Assembly.Load', 'Reflection', 'WebClient', 'Socket',
  'GetKeyboardState', 'GetKeyState(', 'WH_KEYBOARD'
];

/** `[DllImport("user32.dll", ...)] static extern uint SendInput(` -> ['user32', 'SendInput'] */
function bound(source: string): [string, string][] {
  return [...source.matchAll(/\[DllImport\("(\w+)\.dll"[^\]]*\)\]\s*(?:public\s+)?static extern [\w.[\]]+ (\w+)\(/g)].map((m) => [m[1] ?? '', m[2] ?? '']);
}

/** The body of one C# method, braces matched. */
function body(source: string, signature: string): string {
  const at = source.indexOf(signature);
  if (at < 0) throw new Error(`the helper has no "${signature}"`);
  const open = source.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces after "${signature}"`);
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

describe('the helper binds twenty-two Win32 functions and no others', () => {
  it('every bound function is on the list, from the library the list says', () => {
    const functions = bound(INJECT_HELPER_CS);
    expect(functions.length).toBeGreaterThan(0);
    for (const [library, name] of functions) {
      expect(ALLOWED[library], `${library} is not a library the injector may load`).toBeDefined();
      expect(ALLOWED[library], `${library}.${name} is not on the list`).toContain(name);
    }
  });

  it('every function on the list is bound exactly once', () => {
    const functions = bound(INJECT_HELPER_CS).map(([library, name]) => `${library}.${name}`);
    const wanted = Object.entries(ALLOWED).flatMap(([library, names]) => names.map((name) => `${library}.${name}`));
    expect([...functions].sort()).toEqual([...wanted].sort());
    expect(wanted).toHaveLength(22);
  });

  it('there is no DllImport the pattern above could have missed', () => {
    expect(INJECT_HELPER_CS.match(/DllImport/g)).toHaveLength(22);
    expect(INJECT_HELPER_CS.match(/\bextern\b/g)).toHaveLength(22);
    expect(INJECT_HELPER_CS).not.toMatch(/LoadLibrary|GetProcAddress|GetDelegateForFunctionPointer|unsafe|fixed\s*\(/);
  });

  it('the header of helper.ts lists the same twenty-two, and nothing the C# does not bind', () => {
    const header = read('src/inject/helper.ts').split('\nimport ')[0] ?? '';
    for (const [library, names] of Object.entries(ALLOWED)) {
      for (const name of names) expect(header, `${library} ${name} is missing from the header list`).toMatch(new RegExp(`${library}\\s+${name}\\b`));
    }
    expect(header).toMatch(/twenty-two, and no others/);
    // The list itself, row by row: the same functions as the C#, from the same libraries.
    const listed = [...header.matchAll(/^ \*   (user32|kernel32|advapi32)\s+(\w+)/gm)].map((m) => `${m[1]}.${m[2]}`);
    expect([...listed].sort()).toEqual(bound(INJECT_HELPER_CS).map(([library, name]) => `${library}.${name}`).sort());
  });

  it('the header says what the terminal check cannot see', () => {
    const header = (read('src/inject/helper.ts').split('\nimport ')[0] ?? '').replace(/\s*\n \*\s*/g, ' ');
    expect(header).toMatch(/WHAT IT CANNOT SEE: a terminal inside VS Code or another Electron application has that application's window class, not a terminal's, and is not caught\./);
  });

  it('names none of the calls a gesture must never reach, and hooks the mouse only, never the keyboard', () => {
    for (const word of FORBIDDEN) expect(INJECT_HELPER_CS.includes(word), `the helper mentions ${word}`).toBe(false);
    // One hook, the low-level MOUSE hook (14). The low-level keyboard hook is 13.
    expect([...INJECT_HELPER_CS.matchAll(/SetWindowsHookExW\((\d+),/g)].map((m) => m[1])).toEqual(['14']);
  });
});

describe('what the helper can send', () => {
  it('one key only: Ctrl', () => {
    const keys = [...INJECT_HELPER_CS.matchAll(/\bKey\((\w+),/g)].map((m) => m[1]).filter((name) => name !== 'ushort');
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys)).toEqual(new Set(['VK_CONTROL']));
    expect(INJECT_HELPER_CS).toContain('const ushort VK_CONTROL = 0x11;');
    // wScan is never set and KEYEVENTF_SCANCODE (0x0008) / KEYEVENTF_UNICODE (0x0004) never used: no text can be typed.
    expect(INJECT_HELPER_CS).not.toMatch(/wScan\s*=/);
    expect(body(INJECT_HELPER_CS, 'static bool Key(')).toContain('one[0].u.ki.wVk = vk; one[0].u.ki.dwFlags = flags;');
  });

  it('mouse flags from the contract only: move, two buttons, two wheels', () => {
    expect(INJECT_HELPER_CS).toContain('const uint MOVE = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;');
    expect(INJECT_HELPER_CS).toContain('const uint WHEEL = 0x0800, HWHEEL = 0x1000, VIRTUALDESK = 0x4000, ABSOLUTE = 0x8000;');
    const flags = [...INJECT_HELPER_CS.matchAll(/\bMouse\(([^,]+),/g)].map((m) => (m[1] ?? '').trim()).filter((f) => f !== 'uint flags');
    const allowed = ['MOVE | ABSOLUTE | VIRTUALDESK', 'LEFTDOWN', 'LEFTUP', 'RIGHTDOWN', 'RIGHTUP', 'WHEEL', 'HWHEEL'];
    expect(flags.length).toBeGreaterThanOrEqual(7);
    for (const f of flags) expect(allowed, `Mouse(${f}, ...)`).toContain(f);
    // No middle button (0x0020, 0x0040) and no X buttons (0x0080, 0x0100) can be SENT.
    expect(INJECT_HELPER_CS).not.toMatch(/MIDDLEDOWN|MIDDLEUP|XDOWN|XUP|= 0x00[248]0\b/);
  });

  it('every event goes through one SendInput call site, and the dry run returns before it', () => {
    expect(INJECT_HELPER_CS.match(/SendInput\(/g)).toHaveLength(2);
    const send = body(INJECT_HELPER_CS, 'static bool Send(');
    const dry = send.indexOf('if (dry != null) {');
    const real = send.indexOf('uint accepted = SendInput(1, one, inputSize);');
    expect(dry).toBeGreaterThan(0);
    expect(real).toBeGreaterThan(dry);
    // Everything between them ends in a return: a dry run cannot fall through to the real call.
    expect(body(send.slice(dry), 'if (dry != null)')).toMatch(/sent\+\+; return true;\s*\}$/);
    expect(send).toContain('if (accepted == 1) { sent++; return true; }');
    expect(send).toContain('failed++; return false;');
  });

  it('refuses to run at all if INPUT is not laid out as the Windows headers lay it out', () => {
    expect(INJECT_HELPER_CS).toContain('if (inputSize != (IntPtr.Size == 8 ? 40 : 28))');
  });
});

describe('S1 in the C#: when a button is held, and when it is believed released', () => {
  it('held is set true in exactly two places: an accepted press, and a recover that names the button', () => {
    const press = body(INJECT_HELPER_CS, 'static void Press(');
    // Only past a down Windows accepted: a refused SendInput leaves before the booking.
    expect(press).toMatch(/if \(!SendDown\(k\)\) return;[\s\S]*held\[k\] = true; owed\[k\] = false;/);
    expect(body(INJECT_HELPER_CS, 'static void Recover(')).toContain('if (named[k]) { held[k] = true; owed[k] = true; owedAt[k] = -100000; }');
    expect(INJECT_HELPER_CS.match(/held\[k\] = true/g)).toHaveLength(2);
  });

  it('3. a press goes out ONLY into what is trusted at that instant: otherwise nothing is sent, it is counted, and nothing is booked', () => {
    const press = body(INJECT_HELPER_CS, 'static void Press(');
    // The very first thing it does, before anything can be sent.
    expect(press).toMatch(/^\{\s*if \(!Trusted\(\)\) \{ failed\+\+; return; \}/);
    const order = ['if (!Trusted()) { failed++; return; }', 'if (!SendDown(k)) return;', 'held[k] = true; owed[k] = false;', 'if (!Trusted()) { owed[k] = true; owedAt[k] = clock.ElapsedMilliseconds; }'].map((s) => press.indexOf(s));
    expect(order.every((at) => at > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // One down, from one place, and SendDown is called from nowhere else.
    expect(press.match(/SendDown\(/g)).toHaveLength(1);
    expect(INJECT_HELPER_CS.match(/\bSendDown\(k\)/g)).toHaveLength(1);
    // Both presses of the wire go through it: there is no other road to a down.
    const handle = body(INJECT_HELPER_CS, 'static void Handle(');
    expect(handle).toContain('Press(p[2] == "l" ? LEFT : RIGHT)');
    expect(handle).toContain('Press(CTRL)');
    expect(handle).not.toMatch(/SendDown|Mouse\(|Key\(/);
  });

  it('1. an up is booked as released ONLY if Windows accepted it with a normal window in front before AND after', () => {
    const up = body(INJECT_HELPER_CS, 'static void Up(');
    expect(up).toMatch(/bool clear = Trusted\(\);\s*bool accepted = SendUp\(k, why\);/);
    expect(up).toContain('if (accepted && clear && Trusted()) { held[k] = false; owed[k] = false; }');
    expect(up).toContain('else owed[k] = true;');
  });

  it('1. held is cleared in exactly three places: that one, Windows saying the owed button is up, and the dry-run reset', () => {
    expect(INJECT_HELPER_CS.match(/held\[k\] = false/g)).toHaveLength(3);
    expect(body(INJECT_HELPER_CS, 'static bool ResolveOwed()')).toContain('if (!down) { owed[k] = false; held[k] = false; changed = true; continue; }');
    expect(body(INJECT_HELPER_CS, 'static bool Pretend(')).toContain('held[k] = false; owed[k] = false;');
  });

  it('1 and 2. "trusted" is a window in front (not none at all) with neither it NOR the window under the cursor untrusted', () => {
    const trusted = body(INJECT_HELPER_CS, 'static bool Trusted()');
    expect(trusted).toContain('int front = LevelAt(FRONT);');
    // No window in front at all (a secure desktop) is not trusted; then the one in front; then the one a press lands in.
    expect(trusted).toContain('return front != NO_WINDOW && !Untrusted(front) && !Untrusted(LevelAt(UNDER));');
    // And "blocked", which the report carries and the machine refuses to press on, is either of the two.
    expect(body(INJECT_HELPER_CS, 'static bool Blocked()')).toBe('{ return Untrusted(LevelAt(FRONT)) || Untrusted(LevelAt(UNDER)); }');
    expect(body(INJECT_HELPER_CS, 'static string BuildReport(')).toContain('bool blocked = Blocked();');
  });

  it('1 and 4. an owed up goes out again only with everything trusted, no hand on the button, and Windows saying DOWN; and "up" is believed only if trust held across the question', () => {
    const resolve = body(INJECT_HELPER_CS, 'static bool ResolveOwed()');
    const order = [
      'if (!Trusted()) return false;',
      'if (!owed[k] || HandHolds(k)) continue;',
      'bool down = Down(k);',
      // Asked again AFTER Windows answered and BEFORE anything is struck off or sent.
      'if (!Trusted()) return changed;',
      'if (!down) { owed[k] = false; held[k] = false; changed = true; continue; }',
      'if (now - owedAt[k] < OWED_RETRY_MS) continue;',
      'if (SendUp(k, "owed"))'
    ].map((s) => resolve.indexOf(s));
    expect(order.every((at) => at > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(resolve.match(/SendUp\(/g)).toHaveLength(1);
    // Nothing is cleared anywhere in it but on that one line.
    expect(resolve.match(/\[k\] = false/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS).toContain(`const int OWED_RETRY_MS = ${OWED_RETRY_MS};`);
  });

  it('1. the owed ups are looked at on every dead-man tick, and the dead-man does not fire again for what is already owed', () => {
    const loop = body(INJECT_HELPER_CS, 'static void DeadmanLoop()');
    expect(loop).toContain("if (ResolveOwed()) reportDue = 'o';");
    expect(loop).toContain('if (AnyToRelease()) {');
    expect(INJECT_HELPER_CS).toContain('static bool AnyToRelease() { return (held[LEFT] && !owed[LEFT]) || (held[RIGHT] && !owed[RIGHT]) || (held[CTRL] && !owed[CTRL]); }');
  });

  it('never a bare up: release, the dead-man, the end of stdin and the machine\'s own up all go through "held and not already owed"', () => {
    expect(body(INJECT_HELPER_CS, 'static void ReleaseHeld(')).toContain('for (int k = 0; k < 3; k++) if (held[k] && !owed[k]) Up(k, why);');
    expect(body(INJECT_HELPER_CS, 'static void Lift(')).toContain('if (held[k] && !owed[k]) Up(k, "up");');
    // Up is called from those two and nowhere else; SendUp from Up, the owed ups, and the last ditch.
    expect(INJECT_HELPER_CS.match(/\bUp\(k, /g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/\bSendUp\(k, /g)).toHaveLength(3);
  });

  it('2. recover never sends by itself: it marks the named buttons held and owed and lets the same rule decide', () => {
    const recover = body(INJECT_HELPER_CS, 'static void Recover(');
    expect(recover).not.toMatch(/\b(Mouse|Key|SendUp|SendDown|Up)\(/);
    expect(recover).toMatch(/ResolveOwed\(\);\s*\}$/);
  });

  it('2. Windows is asked whether a button is down only through one function, and only where it can be believed', () => {
    expect(INJECT_HELPER_CS.match(/GetAsyncKeyState\(/g)).toHaveLength(2);
    expect(body(INJECT_HELPER_CS, 'static bool Down(')).toContain('return (GetAsyncKeyState(Vk(k)) & 0x8000) != 0;');
    // Down is asked in two places and nowhere else: ResolveOwed and the last ditch. In both, after
    // Trusted(), and its "up" is acted on only after Trusted() has been asked again.
    expect(INJECT_HELPER_CS.match(/\bDown\(k\)/g)).toHaveLength(2);
    expect(body(INJECT_HELPER_CS, 'static bool ResolveOwed()').match(/\bDown\(k\)/g)).toHaveLength(1);
    expect(body(INJECT_HELPER_CS, 'static void LastDitch(').match(/\bDown\(k\)/g)).toHaveLength(1);
    expect(INJECT_HELPER_CS).toContain('static int Vk(int k) { return k == LEFT ? VK_LBUTTON : k == RIGHT ? VK_RBUTTON : VK_CONTROL; }');
    expect(INJECT_HELPER_CS).toContain('const int VK_LBUTTON = 0x01, VK_RBUTTON = 0x02;');
  });

  it('4. a hand on a physical button is known for the two mouse buttons, and never guessed for Ctrl', () => {
    expect(INJECT_HELPER_CS).toContain('static bool HandHolds(int k) { return k < 2 && Thread.VolatileRead(ref hand[k]) != 0; }');
    expect(body(INJECT_HELPER_CS, 'static void LastDitch(')).toContain('if (!held[k] || HandHolds(k)) continue;');
  });

  it('5. the last ditch is taken once, only for what is held, and sends nothing for a button Windows can be asked about and says is up', () => {
    const ditch = body(INJECT_HELPER_CS, 'static void LastDitch(');
    const order = [
      // Once: the exception road reaches it and then the process exit reaches it again.
      'if (ditched) return;',
      'ditched = true;',
      'if (!held[k] || HandHolds(k)) continue;',
      // Skipped ONLY when trust held before the question and after it, and the answer was "up".
      // Any doubt at all and the up goes out: the stated trade, a stray up over a stuck button.
      'if (Trusted() && !Down(k) && Trusted()) continue;',
      'SendUp(k, why);'
    ].map((s) => ditch.indexOf(s));
    expect(order.every((at) => at > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(ditch.match(/SendUp\(/g)).toHaveLength(1);
    // The flag is set there and nowhere else, and nothing ever clears it.
    expect(INJECT_HELPER_CS.match(/\bditched = /g)).toEqual(['ditched = ']);
    expect(INJECT_HELPER_CS).not.toMatch(/ditched = false/);
    // It is the last word. Once taken, the one function everything is sent through refuses, before
    // it does anything else: the dead-man thread of a dying process cannot follow it with a second
    // up, and no press can go out that nothing would be left to release.
    expect(body(INJECT_HELPER_CS, 'static bool Send(')).toMatch(/^\{\s*if \(ditched && !ditching\) \{ failed\+\+; return false; \}/);
    expect(ditch).toMatch(/ditched = true; ditching = true;\s*try \{[\s\S]*\} finally \{ ditching = false; \}\s*\}$/);
    expect(INJECT_HELPER_CS.match(/\bditching = /g)).toEqual(['ditching = ', 'ditching = ']);
    // It is reached only through LetGo, which is all three ways out.
    expect(INJECT_HELPER_CS.match(/\bLastDitch\(/g)).toHaveLength(2);
    // And the trade is written down where the next reader will look for it.
    const header = (read('src/inject/helper.ts').split('\nimport ')[0] ?? '').replace(/\s*\n \*\s*/g, ' ');
    expect(header).toMatch(/THE ONE TRADE: when Windows cannot be asked, the up goes out anyway, unchecked\./);
  });

  it('8. the header says what cannot be told apart for Ctrl, and that no keyboard hook will be added to tell it', () => {
    const header = (read('src/inject/helper.ts').split('\nimport ')[0] ?? '').replace(/\s*\n \*\s*/g, ' ');
    expect(header).toMatch(/KNOWN LIMIT, CTRL\. GetAsyncKeyState\(VK_CONTROL\) answers for the PHYSICAL keyboard as well\./);
    expect(header).toMatch(/could only be told apart by a keyboard hook, and this process must not have one/);
  });

  it('the dead-man is the contract\'s 200 ms, on its own thread, and never touches a pipe', () => {
    expect(INJECT_DEADMAN_MS).toBe(200);
    expect(INJECT_HELPER_CS).toContain(`const int DEADMAN_MS = ${INJECT_DEADMAN_MS};`);
    const loop = body(INJECT_HELPER_CS, 'static void DeadmanLoop()');
    expect(loop).toContain('if (now - lastLineMs >= DEADMAN_MS)');
    expect(loop).toContain('ReleaseHeld("deadman");');
    expect(loop).not.toMatch(/\bWrite\(|output\.|Console\./);
    expect(INJECT_HELPER_CS).toContain('Background(DeadmanLoop);');
  });

  it('no pipe is written while the state lock is held: a reader that stalls cannot stall a release', () => {
    const write = body(INJECT_HELPER_CS, 'static void Write(');
    expect(write).toContain('lock (outGate)');
    expect(write).not.toContain('lock (gate)');
    // Every `lock (gate) { ... }` block: no Write( inside it.
    let at = 0;
    let blocks = 0;
    for (;;) {
      at = INJECT_HELPER_CS.indexOf('lock (gate)', at);
      if (at < 0) break;
      const block = body(INJECT_HELPER_CS.slice(at), 'lock (gate)');
      expect(block, block).not.toMatch(/\bWrite\(/);
      blocks++;
      at += 10;
    }
    expect(blocks).toBeGreaterThanOrEqual(7);
  });

  it('the end of stdin releases what is held; and the process does not leave while an up is owed', () => {
    const run = body(INJECT_HELPER_CS, 'public static int Run(');
    const steps = [
      'while ((line = input.ReadLine()) != null) Handle(line);',
      'lock (gate) { ReleaseHeld("eof"); last = BuildReport(\'e\'); }',
      'Write(last);',
      'lock (gate) { ResolveOwed(); if (!AnyHeld()) break; }',
      'return 0;'
    ].map((s) => run.indexOf(s));
    expect(steps.every((at) => at > 0), JSON.stringify(steps)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
  });

  it('it also lets go, of everything and whatever it believes, on process exit and on any exception', () => {
    const run = body(INJECT_HELPER_CS, 'public static int Run(');
    expect(run).toContain('AppDomain.CurrentDomain.ProcessExit += delegate { LetGo("exit"); };');
    expect(run).toContain('AppDomain.CurrentDomain.UnhandledException += delegate { LetGo("exception"); };');
    expect(run).toMatch(/catch \(Exception ex\) \{\s*LetGo\("exception"\);/);
    expect(INJECT_HELPER_CS).toContain('static void LetGo(string why) { try { lock (gate) { LastDitch(why); } } catch { } }');
  });

  it('only a line that parsed is proof that main is alive', () => {
    expect(body(INJECT_HELPER_CS, 'static void Handle(')).toContain('if (ok) { lastLineMs = clock.ElapsedMilliseconds; lastLineTicks = clock.ElapsedTicks; } else bad++;');
  });

  it('reports at least ten times a second with nothing to do', () => {
    expect(REPORT_EVERY_MS).toBeLessThan(100);
    expect(INJECT_HELPER_CS).toContain(`const int REPORT_EVERY_MS = ${REPORT_EVERY_MS};`);
    expect(body(INJECT_HELPER_CS, 'static void ReportLoop()')).toContain("else if (clock.ElapsedMilliseconds - lastReportMs >= REPORT_EVERY_MS) report = BuildReport('i');");
  });
});

describe('the pretend Windows cannot leak out of a dry run', () => {
  it('the line that sets it is refused unless the helper was started dry', () => {
    expect(body(INJECT_HELPER_CS, 'static void Handle(')).toContain("case 't': ok = dry != null && p.Length == 4 && Pretend(p[2], p[3]); break;");
    // `sim` is switched on in one place, and Pretend is called from one place.
    expect(INJECT_HELPER_CS.match(/\bsim = true/g)).toHaveLength(1);
    expect(INJECT_HELPER_CS.match(/\bPretend\(/g)).toHaveLength(2);
  });

  it('`dry` comes only from the script\'s own parameter, never from a line on stdin', () => {
    expect(INJECT_HELPER_CS.match(/\bdry = /g)).toHaveLength(1);
    expect(body(INJECT_HELPER_CS, 'public static int Run(')).toContain('dry = string.IsNullOrEmpty(dryLog) ? null : dryLog;');
    expect(injectScript()).toContain("param([string]$Dry = '')");
    expect(injectScript()).toContain('$code = [SkyInject]::Run($Dry)');
  });

  it('every place the pretence answers for Windows is behind `if (sim)`', () => {
    expect(body(INJECT_HELPER_CS, 'static bool Down(')).toMatch(/^\{\s*if \(sim\) return PretendDown\(k\);/);
    // The pretence supplies the FACTS (what stands in front and under the cursor, and this
    // process's own level) and nothing else: the judging is the code a real run uses, and has no
    // pretend branch of its own to disagree with it.
    expect(body(INJECT_HELPER_CS, 'static int LevelAt(')).toMatch(/^\{\s*if \(sim\) return PretendLevel\(which\);/);
    expect(body(INJECT_HELPER_CS, 'static int Own()')).toMatch(/^\{\s*if \(sim\) return simOwn;/);
    for (const judge of ['static bool Untrusted(', 'static bool Trusted()', 'static bool Blocked()', 'static void Press(', 'static void Up(', 'static bool ResolveOwed()', 'static void LastDitch(']) {
      expect(body(INJECT_HELPER_CS, judge), judge).not.toMatch(/\bsim\b|\bsim[A-Z]|Pretend/);
    }
    // The pretend levels and the pretend arrival are read only by the pretence itself.
    for (const fact of ['simLevel', 'simOwn', 'simArrive']) {
      const users = ['static int PretendLevel(', 'static bool PretendOpen()', 'static void PretendArrives()', 'static bool PretendDown(', 'static void SimApply()', 'static bool Pretend(', 'static int Own()'];
      const inside = users.reduce((n, name) => n + (body(INJECT_HELPER_CS, name).match(new RegExp(`\\b${fact}\\b`, 'g'))?.length ?? 0), 0);
      // One more for each declaration.
      expect(INJECT_HELPER_CS.match(new RegExp(`\\b${fact}\\b`, 'g'))?.length, fact).toBe(inside + 1);
    }
    // The line that makes the helper throw is behind the same door as the rest of the pretence.
    const pretend = body(INJECT_HELPER_CS, 'static bool Pretend(');
    expect(pretend.indexOf('if (!sim) return false;')).toBeGreaterThan(0);
    expect(pretend.indexOf('throw new InvalidOperationException')).toBeGreaterThan(pretend.indexOf('if (!sim) return false;'));
    expect(INJECT_HELPER_CS.match(/\bthrow\b/g)).toHaveLength(1);
    expect(body(INJECT_HELPER_CS, 'static bool ConsoleUnderCursor()')).toMatch(/^\{\s*if \(sim\) return simConsoleUnder;/);
    expect(body(INJECT_HELPER_CS, 'static bool ConsoleInFront()')).toMatch(/^\{\s*if \(sim\) return simConsoleFront;/);
    // Each pretend window is declared once, read once (there) and set twice (the `c` line, the reset): nowhere else.
    expect(INJECT_HELPER_CS.match(/\bsimConsoleUnder\b/g)).toHaveLength(4);
    expect(INJECT_HELPER_CS.match(/\bsimConsoleFront\b/g)).toHaveLength(4);
    // And the pretend button state is touched only inside the dry branch of Send.
    expect(INJECT_HELPER_CS.match(/\bSimApply\(\)/g)).toHaveLength(2);
    expect(body(body(INJECT_HELPER_CS, 'static bool Send('), 'if (dry != null)')).toContain('if (sim) SimApply();');
  });
});

describe('S4 in the C#: the hook observes and passes on', () => {
  const proc = body(INJECT_HELPER_CS, 'static IntPtr MouseProc(');

  it('has exactly one way out, and it is the next hook\'s answer', () => {
    expect(proc.match(/\breturn\b/g)).toHaveLength(1);
    expect(proc).toMatch(/return CallNextHookEx\(hook, code, wParam, lParam\);\s*\}$/);
  });

  it('takes no lock, writes nothing, and allocates nothing: every mouse event on the machine waits for it', () => {
    expect(proc).not.toMatch(/\block\b|Write\(|File\.|Console\.|new |Thread\.Sleep|WaitOne/);
  });

  it('the real mouse wins: ANY mouse event without the injected flag stamps the time, before it is even sorted', () => {
    // The stamp is the first thing inside the "not injected" branch and sits behind no test of the
    // message: a move, a click with no movement, a wheel turn, a button coming up all reach it.
    expect(proc).toMatch(/if \(code >= 0\) \{\s*long message = wParam\.ToInt64\(\);\s*if \(\(Marshal\.ReadInt32\(lParam, 12\) & 1\) == 0\) \{\s*Interlocked\.Exchange\(ref physicalAt, EpochMs\(\)\);/);
    // physicalAt is written there and read in the report, and nowhere else.
    expect(INJECT_HELPER_CS.match(/ref physicalAt/g)).toHaveLength(2);
  });

  it('an injected event never stamps it, and never counts as a hand holding anything', () => {
    const injected = proc.slice(proc.lastIndexOf('else if (message == 0x0200) Interlocked.Increment(ref movesInjected);'));
    expect(injected.startsWith('else if (message == 0x0200) Interlocked.Increment(ref movesInjected);')).toBe(true);
    expect(injected).not.toMatch(/physicalAt|hand\[/);
    // Everything that touches physicalAt or the hand's state comes before that branch.
    const hand = proc.slice(0, proc.length - injected.length);
    expect(hand).toContain('Interlocked.Exchange(ref physicalAt');
    expect(hand.match(/ref hand\[/g)).toHaveLength(4);
  });

  it('counts a hand\'s moves, button presses and wheel turns apart, by the Windows message', () => {
    // WM_MOUSEMOVE 0x0200; WM_MOUSEWHEEL 0x020A, WM_MOUSEHWHEEL 0x020E;
    // WM_LBUTTONDOWN 0x0201, WM_RBUTTONDOWN 0x0204, WM_MBUTTONDOWN 0x0207, WM_XBUTTONDOWN 0x020B.
    expect(proc).toContain('if (message == 0x0200) Interlocked.Increment(ref movesByHand);');
    expect(proc).toContain('else if (message == 0x020A || message == 0x020E) Interlocked.Increment(ref wheelsByHand);');
    expect(proc).toContain('else if (message == 0x0201 || message == 0x0204 || message == 0x0207 || message == 0x020B) Interlocked.Increment(ref clicksByHand);');
  });

  it('4. keeps which buttons the hand is holding: down sets, up clears, left and right apart', () => {
    // WM_LBUTTONDOWN 0x0201, WM_LBUTTONUP 0x0202, WM_RBUTTONDOWN 0x0204, WM_RBUTTONUP 0x0205.
    expect(proc).toContain('if (message == 0x0201) Interlocked.Exchange(ref hand[LEFT], 1);');
    expect(proc).toContain('else if (message == 0x0202) Interlocked.Exchange(ref hand[LEFT], 0);');
    expect(proc).toContain('else if (message == 0x0204) Interlocked.Exchange(ref hand[RIGHT], 1);');
    expect(proc).toContain('else if (message == 0x0205) Interlocked.Exchange(ref hand[RIGHT], 0);');
    // In a dry-run pretence the tests say what the hand holds; the real hook then leaves it alone.
    expect(proc).toMatch(/if \(!sim\) \{\s*if \(message == 0x0201\)/);
  });

  it('puts the counts in every report, in the order the wire reads them', () => {
    const build = body(INJECT_HELPER_CS, 'static string BuildReport(');
    const order = ['Bits(held)', 'Bits(owed)', 'N(cx)', 'N(cy)', 'handAt == 0', "blocked ? '1' : '0'", "consoleUnder ? '1' : '0'", "consoleFront ? '1' : '0'", 'N(sent)', 'N(failed)', 'N(bad)', 'ref movesInjected', 'ref movesByHand', 'ref clicksByHand', 'ref wheelsByHand', 'N(owedSent)', 'Append(why)'].map((name) => build.indexOf(name));
    expect(order.every((at) => at > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('is the low-level mouse hook (14), on a thread that does nothing but pump messages', () => {
    const loop = body(INJECT_HELPER_CS, 'static void HookLoop()');
    expect(loop).toContain('hook = SetWindowsHookExW(14, keepHook, GetModuleHandleW(null), 0);');
    expect(loop).toContain('while (GetMessageW(out message, IntPtr.Zero, 0, 0) > 0) { }');
    expect(INJECT_HELPER_CS.match(/SetWindowsHookExW\(/g)).toHaveLength(2);
  });
});

describe('S6 and S7 in the C#: what is under the cursor, and what is in front', () => {
  it('S7 asks for the least it needs, and closes what it opens', () => {
    // PROCESS_QUERY_LIMITED_INFORMATION (0x1000), TOKEN_QUERY (0x0008), TokenIntegrityLevel (25).
    const integrity = body(INJECT_HELPER_CS, 'static int IntegrityOf(');
    expect(integrity).toContain('OpenProcess(0x1000, false, pid)');
    expect(integrity).toContain('OpenProcessToken(process, 0x0008, out token)');
    expect(integrity).toContain('finally { CloseHandle(token); }');
    expect(integrity).toContain('finally { CloseHandle(process); }');
    const label = body(INJECT_HELPER_CS, 'static int LabelOf(');
    expect(label).toContain('GetTokenInformation(token, 25, label, LABEL_BYTES, out length)');
    expect(label).toContain('IntPtr label = Marshal.AllocHGlobal(LABEL_BYTES);');
    expect(label).toMatch(/finally \{ Marshal\.FreeHGlobal\(label\); \}\s*\}$/);
    // One process is opened, one token, one question asked of it: each in one place.
    expect(INJECT_HELPER_CS.match(/\bOpenProcess\(/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/\bOpenProcessToken\(/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/\bGetTokenInformation\(/g)).toHaveLength(2);
  });

  it('1. privilege is judged by INTEGRITY LEVEL, which is what Windows blocks by: elevation is never asked', () => {
    // TokenElevation is class 20. A uiAccess process is High and answers "not elevated" to it.
    expect(INJECT_HELPER_CS).not.toMatch(/GetTokenInformation\(token, 20\b/);
    expect(INJECT_HELPER_CS).not.toMatch(/\b[Ee]levat/);
    // The level is the last sub-authority of the label's SID, read from inside the buffer Windows
    // filled and nowhere else: the SID's place, its revision, its authority (16: a mandatory
    // label) and its length are each checked before the number is believed.
    const label = body(INJECT_HELPER_CS, 'static int LabelOf(');
    const order = [
      'long end = Math.Min((long)length, LABEL_BYTES);',
      'long sid = Marshal.ReadIntPtr(label).ToInt64() - label.ToInt64();',
      'if (sid < IntPtr.Size || sid + 8 > end) return UNREADABLE;',
      'int count = Marshal.ReadByte(label, (int)sid + 1);',
      'if (Marshal.ReadByte(label, (int)sid) != 1 || Marshal.ReadByte(label, (int)sid + 7) != 16) return UNREADABLE;',
      'if (count < 1 || sid + 8 + 4 * count > end) return UNREADABLE;',
      'int rid = Marshal.ReadInt32(label, (int)sid + 8 + 4 * (count - 1));',
      'return rid < 0 ? UNREADABLE : rid;'
    ].map((s) => label.indexOf(s));
    expect(order.every((at) => at > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The helper's own level is read once, at start, before a line is read or a thread started.
    expect(INJECT_HELPER_CS.match(/\bownLevel = /g)).toHaveLength(2);
    expect(INJECT_HELPER_CS).toContain('static int ownLevel = UNREADABLE;');
    const run = body(INJECT_HELPER_CS, 'public static int Run(');
    const readAt = run.indexOf('ownLevel = IntegrityOf((uint)pid);');
    expect(readAt).toBeGreaterThan(0);
    for (const later of ['Background(HookLoop)', 'Background(DeadmanLoop)', 'input.ReadLine()']) expect(run.indexOf(later), later).toBeGreaterThan(readAt);
  });

  it('1. a window is untrusted when its level is HIGHER than the helper\'s, or cannot be read at ANY step', () => {
    expect(body(INJECT_HELPER_CS, 'static bool Untrusted(')).toBe('{ return level == UNREADABLE || level > Own(); }');
    expect(INJECT_HELPER_CS).toContain('const int NO_WINDOW = -2, UNREADABLE = -1;');
    // The process, its token: two refusals in IntegrityOf. Then the label itself, three ways for
    // it to be laid out wrongly, and a number that is not a level at all: five in LabelOf.
    expect(body(INJECT_HELPER_CS, 'static int IntegrityOf(').match(/return UNREADABLE;/g)).toHaveLength(2);
    expect(body(INJECT_HELPER_CS, 'static int LabelOf(').match(/UNREADABLE/g)).toHaveLength(5);
    const at = body(INJECT_HELPER_CS, 'static int LevelAt(');
    const order = [
      'if (which == FRONT) window = GetForegroundWindow();',
      // A cursor Windows will not give (another desktop has the input) is not "no window".
      'else { POINT at; if (!GetCursorPos(out at)) return UNREADABLE; window = RootAt(at.X, at.Y); }',
      'if (window == IntPtr.Zero) return NO_WINDOW;',
      'uint pid; GetWindowThreadProcessId(window, out pid);',
      // A window that will not say whose it is was "not blocked" before. It is untrusted.
      'if (pid == 0) return UNREADABLE;',
      // The answer is kept for the same window AND the same process, per place, for a second.
      'if (window == seenWindow[which] && pid == seenPid[which] && now - seenAt[which] < FOREGROUND_RECHECK_MS) return seenLevel[which];',
      'seenLevel[which] = IntegrityOf(pid);'
    ].map((s) => at.indexOf(s));
    expect(order.every((i) => i > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Nothing is exempt: not even a helper that is itself high. A window above THAT blocks it too.
    expect(at).not.toMatch(/return false|return true|HIGH_LEVEL/);
    // IntegrityOf is called for a window there, and for the helper itself at start: nowhere else.
    expect(INJECT_HELPER_CS.match(/\bIntegrityOf\(/g)).toHaveLength(3);
    // What the hello calls "elevated" is the helper's own level, high or above.
    expect(body(INJECT_HELPER_CS, 'public static int Run(')).toContain('(ownLevel >= HIGH_LEVEL ? "1" : "0")');
    expect(INJECT_HELPER_CS).toContain('const int MEDIUM_LEVEL = 0x2000, HIGH_LEVEL = 0x3000;');
  });

  it('S6 a console or terminal is told by its window class, from a short list, whichever window is asked about', () => {
    const classes = /consoleClasses = new string\[\] \{([^}]*)\}/.exec(INJECT_HELPER_CS)?.[1]?.split(',').map((s) => s.trim().replace(/"/g, ''));
    expect(classes).toEqual(['ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS', 'PseudoConsoleWindow', 'mintty', 'PuTTY', 'VirtualConsoleClass']);
    const isConsole = body(INJECT_HELPER_CS, 'static bool IsConsole(IntPtr window, int which)');
    // No window is not a console, and is the first thing asked: a null handle never reaches GetClassNameW.
    expect(isConsole).toMatch(/^\{\s*if \(window == IntPtr\.Zero\) return false;/);
    // A class that cannot be read counts as a console: withholding a right click costs nothing.
    expect(isConsole).toContain('bool hit = GetClassNameW(window, classBuffer, 128) <= 0;');
    expect(isConsole).toContain('foreach (string c in consoleClasses) if (c == name) hit = true;');
    // The class name is compared and dropped: it is never written anywhere.
    expect(INJECT_HELPER_CS.match(/classBuffer/g)).toHaveLength(4);
    // One reader of window classes, one list: both windows are judged by the same rule.
    expect(INJECT_HELPER_CS.match(/GetClassNameW\(/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/\bconsoleClasses\b/g)).toHaveLength(2);
    // An answer is kept per place (under the cursor, in front) and only for the same window.
    expect(isConsole).toContain('if (window == judged[which] && now - judgedAt[which] < FOREGROUND_RECHECK_MS) return judgedIs[which];');
    expect(INJECT_HELPER_CS).toContain('const int UNDER = 0, FRONT = 1;');
  });

  it('S6 the window UNDER THE CURSOR is judged: a press lands there, whoever is in front', () => {
    // The root window at the cursor: WindowFromPoint, then GetAncestor GA_ROOT (2), then its class.
    expect(INJECT_HELPER_CS).toContain('const uint GA_ROOT = 2;');
    // One function finds that window, for S6 (its class) and for S7 (whose it is).
    const rootAt = body(INJECT_HELPER_CS, 'static IntPtr RootAt(int x, int y)');
    const steps = [
      'IntPtr window = WindowFromPoint(at);',
      // Nothing there at all: said before the handle is used for anything.
      'if (window == IntPtr.Zero) return IntPtr.Zero;',
      'IntPtr root = GetAncestor(window, GA_ROOT);',
      'return root != IntPtr.Zero ? root : window;'
    ].map((s) => rootAt.indexOf(s));
    expect(steps.every((i) => i > 0), JSON.stringify(steps)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    // Nothing there is not a terminal: IsConsole answers false for no window before it asks for a class.
    expect(body(INJECT_HELPER_CS, 'static bool ConsoleAt(int x, int y)')).toBe('{ return IsConsole(RootAt(x, y), UNDER); }');
    expect(body(INJECT_HELPER_CS, 'static bool IsConsole(IntPtr window, int which)')).toMatch(/^\{\s*if \(window == IntPtr\.Zero\) return false;/);
    // The point is the cursor as Windows reports it now, not where main last asked it to be.
    const under = body(INJECT_HELPER_CS, 'static bool ConsoleUnderCursor()');
    expect(under).toMatch(/POINT at;\s*if \(!GetCursorPos\(out at\)\) return false;\s*return ConsoleAt\(at\.X, at\.Y\);\s*\}$/);
    // Each of the two functions is called in exactly one place, and GetAncestor only ever for the root.
    expect(INJECT_HELPER_CS.match(/WindowFromPoint\(/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/GetAncestor\(/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/\bConsoleAt\(/g)).toHaveLength(2);
    // RootAt has two callers and no third: the terminal check, and the integrity check.
    expect(INJECT_HELPER_CS.match(/\bRootAt\(/g)).toHaveLength(3);
  });

  it('S6 the window in front is still judged too, and the report says each: either one withholds the right click', () => {
    expect(body(INJECT_HELPER_CS, 'static bool ConsoleInFront()')).toMatch(/return IsConsole\(GetForegroundWindow\(\), FRONT\);\s*\}$/);
    const build = body(INJECT_HELPER_CS, 'static string BuildReport(');
    expect(build).toContain('bool consoleUnder = ConsoleUnderCursor(), consoleFront = ConsoleInFront();');
    // Two digits, side by side, under the cursor first: src/inject/wire.ts ORs them into `console`.
    expect(build).toContain(".Append(consoleUnder ? '1' : '0').Append(consoleFront ? '1' : '0');");
    expect(read('src/inject/wire.ts')).toContain('console: consoleUnder || consoleFront, consoleUnder, consoleFront,');
    // And the owner hands that one bit to the machine, unchanged.
    expect(read('src/main/services/gesture-inject.ts')).toContain('console: wire.console,');
  });

  it('the helper only SAYS it is a console: it sends a right press exactly as it sends any other', () => {
    // Each check is defined once and called once, from the report. Nothing that sends asks.
    expect(INJECT_HELPER_CS.match(/ConsoleUnderCursor\(\)/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/ConsoleInFront\(\)/g)).toHaveLength(2);
    expect(INJECT_HELPER_CS.match(/\bIsConsole\(/g)).toHaveLength(3);
    for (const sender of ['static void Press(', 'static bool SendDown(', 'static bool Send(', 'static bool Mouse(', 'static void Handle(']) {
      expect(body(INJECT_HELPER_CS, sender), sender).not.toContain('Console');
    }
  });

  it('sets per-monitor DPI awareness before it reads a coordinate, and reports what it got', () => {
    const run = body(INJECT_HELPER_CS, 'public static int Run(');
    const set = run.indexOf('SetProcessDpiAwarenessContext(new IntPtr(-4))');
    expect(set).toBeGreaterThan(0);
    for (const later of ['RefreshDesktop(', 'BuildReport(', 'Background(HookLoop)']) expect(run.indexOf(later), later).toBeGreaterThan(set);
    expect(run).toContain('N(before) + " " + N(after)');
  });
});

describe('PowerShell only compiles the class and calls it', () => {
  const script = injectScript();
  const [before = '', rest = ''] = script.split("@'\n");
  const after = rest.split("\n'@\n")[1] ?? '';

  it('the script is a parameter, two preferences, one Add-Type, one call, one exit', () => {
    expect(before.trim().split('\n')).toEqual(["param([string]$Dry = '')", "$ErrorActionPreference = 'Stop'", "$ProgressPreference = 'SilentlyContinue'", 'Add-Type -TypeDefinition']);
    expect(after.trim().split('\n')).toEqual(['$code = [SkyInject]::Run($Dry)', 'exit $code']);
  });

  it('no PowerShell runs per event: nothing in it reads a line, loops, or evaluates', () => {
    const powershell = before + after;
    expect(powershell).not.toMatch(/ReadLine|while|foreach|ConvertFrom-Json|Invoke-Expression|\biex\b|Start-Process|\$input|\[Console\]/i);
  });

  it('the C# sits whole inside a literal here-string that nothing in it can end', () => {
    expect(script).toContain(`@'\n${INJECT_HELPER_CS}\n'@\n`);
    expect(INJECT_HELPER_CS).not.toMatch(/^'@/m);
    expect(INJECT_HELPER_CS).not.toContain('`');
  });

  it('is C# the compiler in Windows PowerShell 5.1 accepts: no interpolated strings, no ?., no out var', () => {
    expect(INJECT_HELPER_CS).not.toMatch(/\$"|\?\.|out var |nameof\(|=>/);
  });

  it('carries the contract\'s numbers, not copies that could drift', () => {
    expect(INJECT_HELPER_CS).not.toContain('${');
    expect(INJECT_HELPER_CS).toMatch(/const int WIRE = 2;/);
    expect(INJECT_HELPER_CS).toMatch(/const int WHEEL_LIMIT = 4800;/);
  });
});

describe('what is gone stays gone', () => {
  // The first design bound user32 through a native module in an Electron utility process.
  const NATIVE_MODULE = ['k', 'o', 'f', 'f', 'i'].join('');

  it('nothing of mine names the native module the first design used', () => {
    const mine = [
      ...walk(join(ROOT, 'src', 'inject')),
      join(ROOT, 'src', 'main', 'services', 'gesture-inject.ts'),
      ...walk(join(ROOT, 'tools')).filter((file) => /gesture-inject/.test(file)),
      ...walk(join(ROOT, 'test')).filter((file) => /gesture-inject/.test(file)),
      join(ROOT, 'package.json'),
      join(ROOT, 'electron.vite.config.ts'),
      join(ROOT, 'electron-builder.yml')
    ];
    const hits = mine.filter((file) => readFileSync(file, 'utf8').toLowerCase().includes(NATIVE_MODULE));
    expect(hits.map((file) => relative(ROOT, file))).toEqual([]);
  });

  it('the injector is not an Electron process: no utility entry, nothing unpacked for it', () => {
    expect(read('electron.vite.config.ts')).not.toMatch(/src\/inject/);
    // Merged with the console, 2026-11-30 (docs/12): its terminal, node-pty, is kept out of the asar,
    // and it is the ONLY thing that is. Until then this line read "no asarUnpack at all". What it
    // holds is the same: nothing of the injector's is among the files the program unpacks.
    const builder = read('electron-builder.yml').replace(/\r\n/g, '\n');
    expect(builder.split('\nasarUnpack:').length - 1).toBe(1);
    const unpacked = /\nasarUnpack:\n((?: +- .*\n)+)/.exec(builder);
    expect(unpacked?.[1]!.trim().split('\n').map((line) => line.trim())).toEqual(['- node_modules/node-pty/**']);
    for (const file of walk(join(ROOT, 'src', 'inject'))) expect(/from 'electron'|utilityProcess|parentPort/.test(readFileSync(file, 'utf8')), relative(ROOT, file)).toBe(false);
    expect(read('src/main/services/gesture-inject.ts')).not.toMatch(/from 'electron'|utilityProcess/);
  });

  it('the window tracker and the owner in main still contain no injection call', () => {
    for (const file of ['src/main/services/window-tracker.ts', 'src/main/services/gesture-inject.ts']) {
      const source = read(file);
      for (const word of ['SendInput', 'keybd_event', 'mouse_event', 'SetCursorPos']) expect(source.includes(word), `${file} mentions ${word}`).toBe(false);
    }
    // The owner binds nothing at all: every Win32 call is in the helper's C#.
    expect(read('src/main/services/gesture-inject.ts').includes('DllImport')).toBe(false);
  });
});
