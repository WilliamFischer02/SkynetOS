/**
 * The injector: the one process in SkynetOS that may touch Windows input
 * (docs/13-GESTURE.md § Contract C, § Safety).
 *
 * It is C#, compiled by Windows PowerShell when it starts, as the desktop helper is
 * (packages/shared/desktop.ts `SkyDesk`), and it lives OUTSIDE Electron's process tree, fed lines
 * on its stdin by main (src/main/services/gesture-inject.ts). PowerShell only compiles the class
 * and calls `Run`; the loop that reads commands and calls SendInput is C#, and no PowerShell runs
 * per event. It decides nothing: it obeys the vocabulary in packages/shared/os-command.ts, spoken
 * as the lines in ./wire.ts.
 *
 * What it holds itself to:
 *
 *  S1  A button is never left down.
 *      - `held` is set only when Windows ACCEPTED the down, and cleared only when the up is KNOWN
 *        to have landed. Those are different things. SendInput reports success even when Windows
 *        drops the event because the window it is for runs above this process (UIPI; Microsoft:
 *        "neither GetLastError nor the return value will indicate the failure"). So an up sent
 *        while its target cannot be TRUSTED (S7: an untrusted window in front or under the cursor;
 *        or no window in front at all: a secure desktop) is OWED: the button stays `held`, the
 *        report says `owed`, and on every dead-man tick the helper looks again. Once everything is
 *        trusted it asks Windows (GetAsyncKeyState), looks once more that the answer could be
 *        believed, and sends the up again if the button is still down, until Windows says it is up.
 *      - NEVER A PRESS INTO WHAT CANNOT BE TRUSTED. A down goes out only if everything is trusted
 *        at that instant. Otherwise nothing is sent: Windows would drop it and say it had not, the
 *        button would be booked held, and its up, later, would be a bare one. The refusal is
 *        counted with SendInput's own (`failed`) and the report that ends the batch shows the
 *        button not held. A down that did go out, into a target that has stopped being trusted by
 *        the time it is looked at again, is held AND owed: Windows is asked, and it gets its up.
 *      - stdin reaching its end means main is gone, however it went: release what is held, and
 *        leave. It needs no cooperation from the process that died. If an up is owed, the helper
 *        stays, alone, until it has been delivered.
 *      - A dead-man on its own thread: something held and no line for INJECT_DEADMAN_MS, release.
 *        That thread takes one lock and writes to no pipe, so a stalled reader cannot stall it.
 *      - NEVER A BARE BUTTON-UP. Up goes out only for what this process holds: a stray
 *        right-button-up opens a context menu (DefWindowProc makes WM_CONTEXTMENU out of
 *        WM_RBUTTONUP). An owed up is sent again only while Windows itself reports the button down.
 *      - Release again on process exit and on an exception nobody caught: the LAST DITCH, once
 *        and never twice. It keeps the rule above wherever it can: with everything trusted it
 *        asks Windows, and a button Windows says is up gets nothing. THE ONE TRADE: when Windows
 *        cannot be asked, the up goes out anyway, unchecked. Nothing will ever run again to
 *        deliver it, and a possible stray up is better than a button stuck down for good.
 *      - `recover` (the first word to an injector replacing a dead one) takes each named button
 *        as held-and-owed and resolves it the same way: up only where Windows says down, and when
 *        Windows cannot be asked (an untrusted window involved) it is NOT concluded to be up.
 *      - Never an up for a button a hand is physically holding: the hook sees the hand's own
 *        presses, and a drag the person is really doing with the mouse is theirs.
 *  S4  A low-level mouse hook that only observes (it always calls the next hook, never swallows,
 *      never waits on anything) keeps the time of the last mouse event of ANY kind (a move, a
 *      button, a wheel) that did not carry LLMHF_INJECTED: a hand, not us.
 *  S6  Every report says whether a right click would land in a console or a terminal, because a
 *      right click pastes there and a paste can answer a prompt. It judges the window UNDER THE
 *      CURSOR (where a press lands, whoever is in front) and the window in front, by window
 *      class; either is enough. The machine withholds right clicks while it is true; the helper
 *      only says. WHAT IT CANNOT SEE: a terminal inside VS Code or another Electron application
 *      has that application's window class, not a terminal's, and is not caught.
 *  S7  Every report says whether an UNTRUSTED window is involved (`blocked`). Two windows are
 *      judged, as for S6: the one in front, and the root window under the cursor, because a press
 *      lands under the cursor and brings that window to the front, after which every up is dropped.
 *      Untrusted is a window whose process runs at a HIGHER INTEGRITY LEVEL than this one, or
 *      whose level Windows would not say at any step (its process id, the process, its token, the
 *      label). Integrity, not elevation, is what Windows blocks by: a uiAccess process (the text
 *      input host, an overlay) runs High and still answers "not elevated". This process's own
 *      level is read once, at start; if that fails, nothing is trusted.
 *
 * KNOWN LIMIT, CTRL. GetAsyncKeyState(VK_CONTROL) answers for the PHYSICAL keyboard as well. So
 * wherever Windows is asked before an up (an owed up, `recover`, the last ditch), a Ctrl key the
 * person is holding reads as "still down", and the up that follows lifts THEIR key until they
 * press it again. A hand on a mouse button is told apart by the mouse hook. A hand on Ctrl could
 * only be told apart by a keyboard hook, and this process must not have one: it would see every
 * key typed on the machine. The limit is stated and accepted, not fixed.
 *
 * WIN32 FUNCTIONS BOUND (twenty-two, and no others; test/gesture-inject-surface.test.ts holds it):
 *
 *   user32    SendInput                            the one call that injects
 *   user32    GetCursorPos                         where the cursor really is
 *   user32    GetSystemMetrics                     the virtual desktop's bounds (76..79)
 *   user32    EnumDisplayMonitors                  the displays, for the report
 *   user32    GetMonitorInfoW                      each display's rectangle and the primary flag
 *   user32    SetProcessDpiAwarenessContext        per-monitor DPI awareness, set first
 *   user32    GetThreadDpiAwarenessContext         what awareness was actually achieved
 *   user32    GetAwarenessFromDpiAwarenessContext
 *   user32    GetForegroundWindow                  S6, S7: the window in front
 *   user32    GetWindowThreadProcessId             S7: whose window it is
 *   user32    GetClassNameW                        S6: is that window a console
 *   user32    WindowFromPoint                      S6, S7: the window under the cursor
 *   user32    GetAncestor                          S6, S7: its root window (GA_ROOT only)
 *   user32    GetAsyncKeyState                     an owed up, `recover`: is that button really down
 *   user32    SetWindowsHookExW                    S4: WH_MOUSE_LL, observing only
 *   user32    CallNextHookEx                       S4: always called
 *   user32    GetMessageW                          S4: the hook thread's message loop
 *   kernel32  GetModuleHandleW                     S4: the module the hook is registered under
 *   kernel32  OpenProcess                          S7: PROCESS_QUERY_LIMITED_INFORMATION only
 *   kernel32  CloseHandle
 *   advapi32  OpenProcessToken                     S7: TOKEN_QUERY only
 *   advapi32  GetTokenInformation                  S7: TokenIntegrityLevel only
 *
 * Deliberately absent: SetCursorPos, keybd_event, mouse_event, any window-moving call, any call
 * that finds a window by name or lists windows, any text or clipboard call, any keyboard hook. The
 * only window looked up is the one under the cursor (WindowFromPoint), and of it only the class
 * and the owning process's integrity level are read: never its title, never its text. The only
 * key is Ctrl (VK 0x11).
 *
 * Constants are from Microsoft Learn, read 2026-11-29 (MOUSEINPUT, KEYBDINPUT, INPUT,
 * GetSystemMetrics, DPI_AWARENESS_CONTEXT, TOKEN_INFORMATION_CLASS, TOKEN_MANDATORY_LABEL, SID,
 * process access rights), and were cross-checked on this desk through read-only P/Invoke:
 * sizeof(INPUT) 40, the virtual desktop and the three monitors, and this process's own integrity
 * level against the one Windows' identity API names (test/gesture-inject-helper.test.ts).
 *
 * The C# is written for the compiler Windows PowerShell 5.1 carries (C# 5): no string
 * interpolation, no `?.`, no `out var`.
 *
 * DRY RUN. With `-Dry <file>` the helper does everything except call SendInput: each event it
 * would have sent is appended to that file with the time and the milliseconds since the last line
 * from main. Probes use it to measure the releases (tools/gesture-inject-probe.ts orphan) without
 * a button ever going down.
 *
 * A PRETEND WINDOWS, in a dry run only. The rules above turn on things a test cannot make happen
 * for real without pressing a button: the integrity level of the window in front and of the one
 * under the cursor (or that Windows would not say it), this process's own level, what
 * GetAsyncKeyState answers, a hand on a physical button, an untrusted window arriving BETWEEN two
 * looks, and a bug that throws. So in a dry run (and never otherwise: the line is refused) `t`
 * lines set those, and a "sent" event changes the pretend button state exactly when the pretend
 * window in front would let it through; a press that lands on an untrusted window under the cursor
 * brings that window to the front, as a real one does. The pretence only supplies the facts: the
 * judging (`Untrusted`, `Trusted`, `Blocked`) is the same code a real run uses. A `t` line also
 * says, separately, whether the window under the cursor and the window in front are terminals (S6).
 * test/gesture-inject-helper.test.ts drives the real compiled class through every rule that way.
 */

import { INJECT_DEADMAN_MS } from '@shared/os-command.js';
import { FOREGROUND_RECHECK_MS, OWED_RETRY_MS, REPORT_EVERY_MS, WHEEL_LIMIT, WIRE_VERSION } from './wire.js';

/** The C# class. Exported so its tests can read exactly what will be compiled. */
export const INJECT_HELPER_CS = String.raw`using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.Globalization;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class SkyInject {
  const int WIRE = ${WIRE_VERSION};
  const int DEADMAN_MS = ${INJECT_DEADMAN_MS};
  const int REPORT_EVERY_MS = ${REPORT_EVERY_MS};
  const int FOREGROUND_RECHECK_MS = ${FOREGROUND_RECHECK_MS};
  const int OWED_RETRY_MS = ${OWED_RETRY_MS};
  const int WHEEL_LIMIT = ${WHEEL_LIMIT};

  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public uint cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public POINT pt; }
  delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data);
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc each, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfoW(IntPtr monitor, ref MONITORINFO info);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int max);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookExW(int id, HookProc proc, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetMessageW(out MSG message, IntPtr window, uint min, uint max);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, uint length, out uint returned);

  // INPUT.type, MOUSEINPUT.dwFlags, KEYBDINPUT (Microsoft Learn).
  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint MOVE = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
  const uint WHEEL = 0x0800, HWHEEL = 0x1000, VIRTUALDESK = 0x4000, ABSOLUTE = 0x8000;
  const uint KEYUP = 0x0002;
  const ushort VK_CONTROL = 0x11;
  const int VK_LBUTTON = 0x01, VK_RBUTTON = 0x02;
  // The three things that can be held, in the order the wire writes them.
  const int LEFT = 0, RIGHT = 1, CTRL = 2;
  // S7. What stands in a place a window is judged, when it is not an integrity level (those are
  // positive): no window there at all, or one whose level Windows would not say.
  const int NO_WINDOW = -2, UNREADABLE = -1;
  const int MEDIUM_LEVEL = 0x2000, HIGH_LEVEL = 0x3000;
  // Room for TOKEN_MANDATORY_LABEL and the SID it points at, with plenty to spare (it takes 28).
  const int LABEL_BYTES = 96;

  // Everything below 'gate' is guarded by it. No pipe is ever written while it is held.
  static readonly object gate = new object();
  static readonly object outGate = new object();
  static readonly CultureInfo inv = CultureInfo.InvariantCulture;
  static readonly Stopwatch clock = Stopwatch.StartNew();
  static readonly INPUT[] one = new INPUT[1];
  // held: this process pressed it (or was told by 'recover' that a dead one did) and it is not
  // yet KNOWN to be up. owed: an up for it went out, or could not go out, while its landing could
  // not be known (or its DOWN went out into a target that then stopped being trusted); it is still
  // ours to deliver. owed is never true without held.
  static readonly bool[] held = new bool[3];
  static readonly bool[] owed = new bool[3];
  static readonly long[] owedAt = new long[3];
  static long sent, failed, bad, seq, owedSent;
  static long lastLineMs, lastLineTicks, lastReportMs;
  static int cx, cy, vx, vy, vw, vh;
  static string desktopLine;
  static bool desktopDirty;
  static char reportDue;
  // S7. This process's own integrity level, read once at start; and, for each of the two places a
  // window is judged, the last window seen there, whose it was, its level, and when that was read.
  static int ownLevel = UNREADABLE;
  static readonly IntPtr[] seenWindow = new IntPtr[2];
  static readonly uint[] seenPid = new uint[2];
  static readonly int[] seenLevel = new int[2];
  static readonly long[] seenAt = new long[] { -100000, -100000 };
  // The last ditch has been taken (it is taken once), and is being taken now. After it nothing
  // more is sent by anyone: it was the last word, and nothing would be left to undo a press.
  static bool ditched, ditching;
  static int inputSize;
  static string dry;
  static TextWriter output;
  // Written by the hook thread only, read under no lock: epoch milliseconds, 0 for never; and how
  // many mouse moves it has seen with the injected flag, and how many moves, button presses and
  // wheel turns without it, so a probe can tell that our own events are counted as ours even
  // while a hand is on the mouse.
  static long physicalAt, movesInjected, movesByHand, clicksByHand, wheelsByHand;
  // Written by the hook thread only: 1 while a hand is physically holding the left, the right button.
  static readonly int[] hand = new int[2];
  static IntPtr hook;
  static HookProc keepHook;
  static readonly ManualResetEvent hookReady = new ManualResetEvent(false);
  // A PRETEND WINDOWS, in a dry run only: the integrity level of this process, of the window under
  // the cursor and of the window in front (or that there is none, or that Windows would not say);
  // what GetAsyncKeyState would answer; whether the one sending call refuses; and an untrusted
  // window that arrives at a chosen instant. Set by 't' lines, which are refused unless dry.
  static bool sim, simRefuse, simConsoleUnder, simConsoleFront;
  static long simUnblockAt;
  static int simOwn, simArrive;
  static readonly int[] simLevel = new int[2];
  static readonly bool[] simDown = new bool[3];
  const int ARRIVES_WHEN_ASKED = 1, ARRIVES_BEFORE_SEND = 2, ARRIVES_AFTER_SEND = 3;
  // The pretend untrusted window can be set to leave by itself, for the one case where nobody is
  // left to say so: the helper alone after its stdin has ended, with an up still owed.
  static int PretendLevel(int which) {
    if (simUnblockAt > 0 && clock.ElapsedMilliseconds >= simUnblockAt) { simLevel[UNDER] = simOwn; simLevel[FRONT] = simOwn; simUnblockAt = 0; }
    return simLevel[which];
  }
  // The pretend Windows lets an injected event through, and answers for a key truthfully, exactly
  // when the real one is taken to: with a window in front that is not above this process.
  static bool PretendOpen() { int front = PretendLevel(FRONT); return front != NO_WINDOW && !Untrusted(front); }
  // A window one level above this process comes to the front, now.
  static void PretendArrives() { simArrive = 0; simLevel[FRONT] = simOwn + 0x1000; }
  static bool PretendDown(int k) {
    if (simArrive == ARRIVES_WHEN_ASKED) PretendArrives();
    return PretendOpen() && simDown[k];
  }

  static string N(long v) { return v.ToString(inv); }
  static long EpochMs() { return (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000; }

  static void Write(string text) {
    lock (outGate) { try { output.Write(text); output.Write('\n'); output.Flush(); } catch { } }
  }

  // DRY RUN: what would have been sent, when, and how long after main's last line.
  static void DryLog(string what) {
    try {
      double since = (clock.ElapsedTicks - lastLineTicks) * 1000.0 / Stopwatch.Frequency;
      File.AppendAllText(dry, N(EpochMs()) + " " + since.ToString("F2", inv) + " " + what + "\n");
    } catch { }
  }
  // The pretend Windows takes an event exactly when the real one is taken to: not while the window
  // in front is above this process. A button going down on an untrusted window under the cursor
  // brings that window to the front: from then on nothing gets through, the up least of all.
  static void SimApply() {
    if (simArrive == ARRIVES_BEFORE_SEND) PretendArrives();
    if (PretendOpen()) {
      if (one[0].type == INPUT_MOUSE) {
        uint f = one[0].u.mi.dwFlags;
        if ((f & LEFTDOWN) != 0) simDown[LEFT] = true;
        if ((f & LEFTUP) != 0) simDown[LEFT] = false;
        if ((f & RIGHTDOWN) != 0) simDown[RIGHT] = true;
        if ((f & RIGHTUP) != 0) simDown[RIGHT] = false;
        if ((f & (LEFTDOWN | RIGHTDOWN)) != 0 && Untrusted(PretendLevel(UNDER))) simLevel[FRONT] = simLevel[UNDER];
      }
      else if (one[0].u.ki.wVk == VK_CONTROL) simDown[CTRL] = (one[0].u.ki.dwFlags & KEYUP) == 0;
    }
    if (simArrive == ARRIVES_AFTER_SEND) PretendArrives();
  }

  // One SendInput call. True when Windows accepted the event, which is NOT the same as the event
  // having reached anything: see Up.
  static bool Send(string what) {
    if (ditched && !ditching) { failed++; return false; }
    if (dry != null) {
      if (sim && simRefuse) { failed++; return false; }
      DryLog(what);
      if (sim) SimApply();
      sent++; return true;
    }
    uint accepted = SendInput(1, one, inputSize);
    if (accepted == 1) { sent++; return true; }
    failed++; return false;
  }
  static bool Mouse(uint flags, int dx, int dy, int data, string what) {
    one[0] = new INPUT(); one[0].type = INPUT_MOUSE;
    one[0].u.mi.dx = dx; one[0].u.mi.dy = dy; one[0].u.mi.mouseData = unchecked((uint)data); one[0].u.mi.dwFlags = flags;
    return Send(what);
  }
  static bool Key(ushort vk, uint flags, string what) {
    one[0] = new INPUT(); one[0].type = INPUT_KEYBOARD;
    one[0].u.ki.wVk = vk; one[0].u.ki.dwFlags = flags;
    return Send(what);
  }

  // PARITY: this is packages/shared/os-command.ts toAbsolute, in whole numbers.
  // clamp(round((v - origin) * 65535 / max(1, size - 1))), halves rounding up as Math.round does.
  public static int Norm(int v, int origin, int size) {
    long span = Math.Max(1, size - 1); long a = (long)v - origin;
    if (a <= 0) return 0; if (a >= span) return 65535;
    return (int)((2 * a * 65535 + span) / (2 * span));
  }

  static void Move(int x, int y) {
    RefreshDesktop(false);
    if (vw <= 0 || vh <= 0) { failed++; return; }
    int nx = Norm(x, vx, vw), ny = Norm(y, vy, vh);
    Mouse(MOVE | ABSOLUTE | VIRTUALDESK, nx, ny, 0, "move " + N(x) + " " + N(y) + " as " + N(nx) + " " + N(ny));
  }

  static string Name(int k) { return k == LEFT ? "left" : k == RIGHT ? "right" : "ctrl"; }
  static int Vk(int k) { return k == LEFT ? VK_LBUTTON : k == RIGHT ? VK_RBUTTON : VK_CONTROL; }
  static bool SendDown(int k) {
    if (k == LEFT) return Mouse(LEFTDOWN, 0, 0, 0, "left down");
    if (k == RIGHT) return Mouse(RIGHTDOWN, 0, 0, 0, "right down");
    return Key(VK_CONTROL, 0, "ctrl down");
  }
  static bool SendUp(int k, string why) {
    if (k == LEFT) return Mouse(LEFTUP, 0, 0, 0, "left up (" + why + ")");
    if (k == RIGHT) return Mouse(RIGHTUP, 0, 0, 0, "right up (" + why + ")");
    return Key(VK_CONTROL, KEYUP, "ctrl up (" + why + ")");
  }
  // A hand is physically holding that button (the hook saw its own, uninjected, press). Ctrl has
  // no such answer: there is no keyboard hook here, and there will not be one.
  static bool HandHolds(int k) { return k < 2 && Thread.VolatileRead(ref hand[k]) != 0; }
  // Does Windows say it is down? Behind a window above this process GetAsyncKeyState answers 0
  // whatever is true, so this is only ever asked when Trusted(), and its "up" is only ever acted
  // on after Trusted() has been asked AGAIN: the window may have arrived in between.
  static bool Down(int k) {
    if (sim) return PretendDown(k);
    return (GetAsyncKeyState(Vk(k)) & 0x8000) != 0;
  }
  // S7. Is that a window this process cannot reach, or cannot be sure it reaches? One whose level
  // Windows would not say, or one above this process. (No window at all is neither.) If this
  // process's own level could not be read, every window is above it.
  static bool Untrusted(int level) { return level == UNREADABLE || level > Own(); }
  // An untrusted window is involved: the one in front, or the one a press would land in.
  static bool Blocked() { return Untrusted(LevelAt(FRONT)) || Untrusted(LevelAt(UNDER)); }
  // Would an event sent now land, and can GetAsyncKeyState be believed? Only with a window in
  // front (none at all is a secure desktop: the lock screen, a consent prompt), and with neither
  // that window nor the one under the cursor untrusted (UIPI drops injected input, silently).
  static bool Trusted() {
    int front = LevelAt(FRONT);
    return front != NO_WINDOW && !Untrusted(front) && !Untrusted(LevelAt(UNDER));
  }

  // A press goes out ONLY into what is trusted at this instant. Into anything else Windows would
  // drop the down and say it had not: the button would be booked held, and its up, later, would
  // be a bare one. So nothing is sent, the refusal is counted, and the button is not held (one
  // already held, or owed, stays exactly as it was).
  static void Press(int k) {
    if (!Trusted()) { failed++; return; }
    if (!SendDown(k)) return;
    // A new press is a new fact: whatever was owed for this button is superseded by it.
    held[k] = true; owed[k] = false;
    // Looked at again, as an up is: a target that stopped being trusted while the down went out
    // may have swallowed it, or may swallow its up. Held AND owed: Windows is asked as soon as it
    // can be, and the button gets its up if it is down and is struck off if it is not.
    if (!Trusted()) { owed[k] = true; owedAt[k] = clock.ElapsedMilliseconds; }
  }
  // One held button let go. It is booked as released ONLY if Windows accepted the up AND
  // everything was trusted before and after it. Otherwise the up is OWED: the button stays held.
  static void Up(int k, string why) {
    bool clear = Trusted();
    bool accepted = SendUp(k, why);
    owedAt[k] = clock.ElapsedMilliseconds;
    if (accepted && clear && Trusted()) { held[k] = false; owed[k] = false; }
    else owed[k] = true;
  }
  // The machine's own up. Never a bare one: only for what is held, and not again for what is owed.
  static void Lift(int k) {
    if (held[k] && !owed[k]) Up(k, "up");
  }
  static int Clamp(int v) { return v > WHEEL_LIMIT ? WHEEL_LIMIT : v < -WHEEL_LIMIT ? -WHEEL_LIMIT : v; }
  static void Wheel(int dy, int dx) {
    // Vertical and horizontal are separate events: both read their amount from mouseData.
    dy = Clamp(dy); dx = Clamp(dx);
    if (dy != 0) Mouse(WHEEL, 0, 0, dy, "wheel " + N(dy));
    if (dx != 0) Mouse(HWHEEL, 0, 0, dx, "hwheel " + N(dx));
  }
  // Up for what THIS process holds and has not already tried to let go.
  static void ReleaseHeld(string why) {
    for (int k = 0; k < 3; k++) if (held[k] && !owed[k]) Up(k, why);
  }
  static bool AnyHeld() { return held[LEFT] || held[RIGHT] || held[CTRL]; }
  static bool AnyToRelease() { return (held[LEFT] && !owed[LEFT]) || (held[RIGHT] && !owed[RIGHT]) || (held[CTRL] && !owed[CTRL]); }

  // THE OWED UPS. Called on every dead-man tick, after 'recover', and until the process may leave.
  // Nothing is sent unless everything is trusted (so the up will land and Windows can be asked),
  // no hand is on that button, and Windows itself says it is still down: never a bare up.
  // A button is struck off only when Windows says it is up AND that answer can be believed: trust
  // is looked at before the question and again after it, because an untrusted window that arrives
  // between the two makes Windows answer "up" for a button that is down. True when anything changed.
  static bool ResolveOwed() {
    if (!(owed[LEFT] || owed[RIGHT] || owed[CTRL])) return false;
    if (!Trusted()) return false;
    bool changed = false; long now = clock.ElapsedMilliseconds;
    for (int k = 0; k < 3; k++) {
      if (!owed[k] || HandHolds(k)) continue;
      bool down = Down(k);
      if (!Trusted()) return changed;
      if (!down) { owed[k] = false; held[k] = false; changed = true; continue; }
      if (now - owedAt[k] < OWED_RETRY_MS) continue;
      owedAt[k] = now;
      if (SendUp(k, "owed")) { owedSent++; changed = true; }
    }
    return changed;
  }
  // What a dead predecessor may have left down. Each named button is taken as held and owed, and
  // resolved like any other owed up: at once if Windows can be asked now, later if it cannot.
  // It is never concluded to be up just because Windows would not say.
  static void Recover(bool left, bool right, bool ctrl) {
    bool[] named = new bool[] { left, right, ctrl };
    for (int k = 0; k < 3; k++) if (named[k]) { held[k] = true; owed[k] = true; owedAt[k] = -100000; }
    ResolveOwed();
  }
  // THE LAST DITCH. The process is ending and nothing will run after this. Taken ONCE: the
  // exception road reaches here and then the process exits, which reaches here again, and a
  // second up for the same button would be a bare one. Only for what this process holds (owed
  // included: owed is never true without held), and not for a button a hand is holding. Where
  // Windows can be asked (everything trusted, before the question and after it) and says the
  // button is up, nothing is sent: never a bare up. THE TRADE, when it cannot be asked: the up
  // goes out unchecked. It may be a stray one (a context menu, at worst). The other choice is a
  // button nobody is left to let go of, and that is worse. And it is the LAST word: once it has
  // been taken the one sending call refuses everything, so that no thread still running in a
  // dying process (the dead-man, least of all) follows it with a second up or a new press.
  static void LastDitch(string why) {
    if (ditched) return;
    ditched = true; ditching = true;
    try {
      for (int k = 0; k < 3; k++) {
        if (!held[k] || HandHolds(k)) continue;
        if (Trusted() && !Down(k) && Trusted()) continue;
        SendUp(k, why);
      }
    } finally { ditching = false; }
  }

  // S7. The integrity level of a process: the last sub-authority (the RID) of the SID in its
  // token's TOKEN_MANDATORY_LABEL. 0x1000 low, 0x2000 medium, 0x3000 high, 0x4000 system.
  // UNREADABLE when Windows would not say, at any step: the process, its token, the label.
  static int IntegrityOf(uint pid) {
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return UNREADABLE;
    try {
      IntPtr token;
      if (!OpenProcessToken(process, 0x0008, out token)) return UNREADABLE;
      try { return LabelOf(token); }
      finally { CloseHandle(token); }
    } finally { CloseHandle(process); }
  }
  // TokenIntegrityLevel (25) fills the buffer with a pointer to a SID, its attributes, and then
  // the SID itself: revision 1, a count of sub-authorities, the authority (six bytes, the last of
  // them 16 for a mandatory label), and the sub-authorities, four bytes each. Anything not laid
  // out like that, or not inside what Windows said it wrote, is UNREADABLE.
  static int LabelOf(IntPtr token) {
    IntPtr label = Marshal.AllocHGlobal(LABEL_BYTES);
    try {
      uint length;
      if (!GetTokenInformation(token, 25, label, LABEL_BYTES, out length)) return UNREADABLE;
      long end = Math.Min((long)length, LABEL_BYTES);
      long sid = Marshal.ReadIntPtr(label).ToInt64() - label.ToInt64();
      if (sid < IntPtr.Size || sid + 8 > end) return UNREADABLE;
      int count = Marshal.ReadByte(label, (int)sid + 1);
      if (Marshal.ReadByte(label, (int)sid) != 1 || Marshal.ReadByte(label, (int)sid + 7) != 16) return UNREADABLE;
      if (count < 1 || sid + 8 + 4 * count > end) return UNREADABLE;
      int rid = Marshal.ReadInt32(label, (int)sid + 8 + 4 * (count - 1));
      return rid < 0 ? UNREADABLE : rid;
    } finally { Marshal.FreeHGlobal(label); }
  }
  static int Own() { if (sim) return simOwn; return ownLevel; }
  // What stands at one of the two places: NO_WINDOW, UNREADABLE, or the integrity level of the
  // process that owns the window there. In front: the foreground window. Under the cursor: the
  // root window at the point Windows says the cursor is at, which is where a press lands. A
  // cursor that cannot be read (another desktop has the input) is UNREADABLE, and so is a window
  // that will not say whose it is. The level is kept per place, for the same window and process only.
  static int LevelAt(int which) {
    if (sim) return PretendLevel(which);
    IntPtr window;
    if (which == FRONT) window = GetForegroundWindow();
    else { POINT at; if (!GetCursorPos(out at)) return UNREADABLE; window = RootAt(at.X, at.Y); }
    if (window == IntPtr.Zero) return NO_WINDOW;
    uint pid; GetWindowThreadProcessId(window, out pid);
    if (pid == 0) return UNREADABLE;
    long now = clock.ElapsedMilliseconds;
    if (window == seenWindow[which] && pid == seenPid[which] && now - seenAt[which] < FOREGROUND_RECHECK_MS) return seenLevel[which];
    seenWindow[which] = window; seenPid[which] = pid; seenAt[which] = now; seenLevel[which] = IntegrityOf(pid);
    return seenLevel[which];
  }

  // S6. Would a right click land in a console or a terminal? It PASTES there, and a paste can
  // answer a prompt, so the machine withholds right clicks while this is true. TWO windows are
  // judged, because a click goes to the window UNDER THE CURSOR, not to the one in front: hands
  // are armed from the JARVIS window, so JARVIS is in front while the pointer may be over an
  // agent's terminal. So: the root window at the cursor (WindowFromPoint, then GetAncestor
  // GA_ROOT), and the foreground window. Either one being a terminal is enough.
  // Told by the window's class, from a short list:
  //   ConsoleWindowClass             the classic console host (cmd, PowerShell outside a terminal)
  //   CASCADIA_HOSTING_WINDOW_CLASS  Windows Terminal (seen on this desk, 2026-11-29)
  //   PseudoConsoleWindow            a console's own hidden window, should it ever be judged
  //   mintty                         Git Bash, Cygwin, MSYS2
  //   PuTTY                          PuTTY (its default right click is paste)
  //   VirtualConsoleClass            ConEmu, Cmder
  // WHAT THIS CANNOT SEE: a terminal inside VS Code, another editor, or an Electron terminal
  // (Hyper, Tabby) has that application's window class (Chrome_WidgetWin_1), not a terminal's.
  // A right click there is NOT withheld by this. A class that cannot be read counts as a
  // console: withholding a right click costs nothing.
  static readonly string[] consoleClasses = new string[] { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "PseudoConsoleWindow", "mintty", "PuTTY", "VirtualConsoleClass" };
  static readonly StringBuilder classBuffer = new StringBuilder(128);
  // The last window judged in each of the two places, and for how long the answer is kept.
  static readonly IntPtr[] judged = new IntPtr[2];
  static readonly bool[] judgedIs = new bool[2];
  static readonly long[] judgedAt = new long[] { -100000, -100000 };
  const int UNDER = 0, FRONT = 1;
  const uint GA_ROOT = 2;
  static bool IsConsole(IntPtr window, int which) {
    if (window == IntPtr.Zero) return false;
    long now = clock.ElapsedMilliseconds;
    if (window == judged[which] && now - judgedAt[which] < FOREGROUND_RECHECK_MS) return judgedIs[which];
    classBuffer.Length = 0;
    bool hit = GetClassNameW(window, classBuffer, 128) <= 0;
    if (!hit) { string name = classBuffer.ToString(); foreach (string c in consoleClasses) if (c == name) hit = true; }
    judged[which] = window; judgedIs[which] = hit; judgedAt[which] = now;
    return hit;
  }
  // The root window at a point: where a press there would land, whoever is in front. Null when
  // no window is there at all. S6 reads its class and S7 the level of the process that owns it.
  static IntPtr RootAt(int x, int y) {
    POINT at; at.X = x; at.Y = y;
    IntPtr window = WindowFromPoint(at);
    if (window == IntPtr.Zero) return IntPtr.Zero;
    IntPtr root = GetAncestor(window, GA_ROOT);
    return root != IntPtr.Zero ? root : window;
  }
  // No window there at all is not a terminal, and is not asked for a class: IsConsole says so first.
  static bool ConsoleAt(int x, int y) { return IsConsole(RootAt(x, y), UNDER); }
  // Where a press would land right now: under the cursor.
  static bool ConsoleUnderCursor() {
    if (sim) return simConsoleUnder;
    POINT at;
    if (!GetCursorPos(out at)) return false;
    return ConsoleAt(at.X, at.Y);
  }
  static bool ConsoleInFront() {
    if (sim) return simConsoleFront;
    return IsConsole(GetForegroundWindow(), FRONT);
  }

  // The bounds are four cheap reads, taken before every move and every report; the display list
  // is read again only when they changed, or when main says the layout did.
  static void RefreshDesktop(bool force) {
    int x = GetSystemMetrics(76), y = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79);
    if (!force && desktopLine != null && x == vx && y == vy && w == vw && h == vh) return;
    vx = x; vy = y; vw = w; vh = h;
    var rects = new List<string>();
    MonitorEnumProc each = delegate (IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data) {
      var info = new MONITORINFO(); info.cbSize = (uint)Marshal.SizeOf(typeof(MONITORINFO));
      if (GetMonitorInfoW(monitor, ref info)) {
        rects.Add(N(info.rcMonitor.L) + " " + N(info.rcMonitor.T) + " " + N(info.rcMonitor.R - info.rcMonitor.L) + " " + N(info.rcMonitor.B - info.rcMonitor.T) + " " + ((info.dwFlags & 1) != 0 ? "1" : "0"));
      }
      return true;
    };
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, each, IntPtr.Zero);
    GC.KeepAlive(each);
    string line = "D " + N(vx) + " " + N(vy) + " " + N(vw) + " " + N(vh) + " " + N(rects.Count);
    foreach (string r in rects) line += " " + r;
    if (line != desktopLine) { desktopLine = line; desktopDirty = true; }
  }

  static string Bits(bool[] set) { return (set[LEFT] ? "1" : "0") + (set[RIGHT] ? "1" : "0") + (set[CTRL] ? "1" : "0"); }

  // Called with 'gate' held. Returns the line(s) to write once it is let go.
  static string BuildReport(char why) {
    RefreshDesktop(false);
    POINT point; if (GetCursorPos(out point)) { cx = point.X; cy = point.Y; }
    bool blocked = Blocked();
    bool consoleUnder = ConsoleUnderCursor(), consoleFront = ConsoleInFront();
    long handAt = Interlocked.Read(ref physicalAt);
    var sb = new StringBuilder(220);
    if (desktopDirty) { sb.Append(desktopLine).Append('\n'); desktopDirty = false; }
    sb.Append("R ").Append(N(seq)).Append(' ').Append(Bits(held)).Append(' ').Append(Bits(owed));
    sb.Append(' ').Append(N(cx)).Append(' ').Append(N(cy)).Append(' ').Append(handAt == 0 ? "-" : N(handAt));
    sb.Append(' ').Append(blocked ? '1' : '0').Append(' ').Append(consoleUnder ? '1' : '0').Append(consoleFront ? '1' : '0');
    sb.Append(' ').Append(N(sent)).Append(' ').Append(N(failed)).Append(' ').Append(N(bad));
    sb.Append(' ').Append(N(Interlocked.Read(ref movesInjected))).Append(' ').Append(N(Interlocked.Read(ref movesByHand)));
    sb.Append(' ').Append(N(Interlocked.Read(ref clicksByHand))).Append(' ').Append(N(Interlocked.Read(ref wheelsByHand)));
    sb.Append(' ').Append(N(owedSent)).Append(' ').Append(why);
    lastReportMs = clock.ElapsedMilliseconds;
    return sb.ToString();
  }

  static bool Int(string s, out int v) { return int.TryParse(s, NumberStyles.AllowLeadingSign, inv, out v); }
  static bool Bit(string s) { return s == "0" || s == "1"; }
  static bool BitString(string s, int n) { if (s.Length != n) return false; foreach (char c in s) if (c != '0' && c != '1') return false; return true; }

  // A pretend integrity level, as one letter: l low, m medium, h high, s system, x Windows would
  // not say; and, for a window only, - there is no window there.
  static bool PretendLevelOf(char c, bool window, out int level) {
    level = c == 'l' ? 0x1000 : c == 'm' ? MEDIUM_LEVEL : c == 'h' ? HIGH_LEVEL : c == 's' ? 0x4000 : c == 'x' ? UNREADABLE : NO_WINDOW;
    return level != NO_WINDOW || (window && c == '-');
  }
  // DRY RUN ONLY: set the pretend Windows. z start again (this process and both windows at
  // medium); b a window one level above this process is (1) or is not (0) in front; i two
  // letters: the level of the window under the cursor, then of the window in front; o one letter:
  // this process's own level; u every untrusted window leaves by itself after this many
  // milliseconds; a an untrusted window comes to the front at a chosen instant: k when the key
  // state is next asked, d just before the next event is sent (which is dropped), s just after it
  // (which landed); c two bits: the window under the cursor is a console, the window in front is
  // a console; k what GetAsyncKeyState says, as three bits; n which buttons a hand holds, as two
  // bits; f the one sending call refuses (1) or accepts (0); x a bug: an exception nobody caught.
  static bool Pretend(string what, string value) {
    if (what == "z" && value == "0") {
      sim = true; simRefuse = false; simConsoleUnder = false; simConsoleFront = false; simUnblockAt = 0;
      simOwn = MEDIUM_LEVEL; simLevel[UNDER] = MEDIUM_LEVEL; simLevel[FRONT] = MEDIUM_LEVEL; simArrive = 0;
      for (int k = 0; k < 3; k++) { held[k] = false; owed[k] = false; owedAt[k] = 0; simDown[k] = false; }
      Thread.VolatileWrite(ref hand[LEFT], 0); Thread.VolatileWrite(ref hand[RIGHT], 0);
      return true;
    }
    if (!sim) return false;
    int ms, under, front;
    if (what == "b" && Bit(value)) { simLevel[FRONT] = value == "1" ? simOwn + 0x1000 : simOwn; simUnblockAt = 0; return true; }
    if (what == "i" && value.Length == 2 && PretendLevelOf(value[0], true, out under) && PretendLevelOf(value[1], true, out front)) { simLevel[UNDER] = under; simLevel[FRONT] = front; simUnblockAt = 0; return true; }
    if (what == "o" && value.Length == 1 && PretendLevelOf(value[0], false, out under)) { simOwn = under; return true; }
    if (what == "a" && (value == "k" || value == "d" || value == "s")) { simArrive = value == "k" ? ARRIVES_WHEN_ASKED : value == "d" ? ARRIVES_BEFORE_SEND : ARRIVES_AFTER_SEND; return true; }
    if (what == "x" && value == "0") throw new InvalidOperationException("a pretend bug");
    if (what == "u" && Int(value, out ms) && ms > 0) { simUnblockAt = clock.ElapsedMilliseconds + ms; return true; }
    if (what == "f" && Bit(value)) { simRefuse = value == "1"; return true; }
    if (what == "c" && BitString(value, 2)) { simConsoleUnder = value[0] == '1'; simConsoleFront = value[1] == '1'; return true; }
    if (what == "k" && BitString(value, 3)) { for (int k = 0; k < 3; k++) simDown[k] = value[k] == '1'; return true; }
    if (what == "n" && BitString(value, 2)) { for (int k = 0; k < 2; k++) Thread.VolatileWrite(ref hand[k], value[k] == '1' ? 1 : 0); return true; }
    return false;
  }

  // One line from main: "<seq> <op> [args]" (src/inject/wire.ts).
  static void Handle(string line) {
    string report = null;
    lock (gate) {
      bool ok = false;
      string[] p = line.Length > 0 && line.Length <= 96 ? line.Split(' ') : new string[0];
      long s = 0;
      if (p.Length >= 2 && p[1].Length == 1 && long.TryParse(p[0], NumberStyles.None, inv, out s)) {
        int a = 0, b = 0;
        switch (p[1][0]) {
          case 'm': ok = p.Length == 4 && Int(p[2], out a) && Int(p[3], out b); if (ok) Move(a, b); break;
          case 'b': ok = p.Length == 4 && (p[2] == "l" || p[2] == "r") && Bit(p[3]); if (ok) { if (p[3] == "1") Press(p[2] == "l" ? LEFT : RIGHT); else Lift(p[2] == "l" ? LEFT : RIGHT); } break;
          case 'w': ok = p.Length == 4 && Int(p[2], out a) && Int(p[3], out b); if (ok) Wheel(a, b); break;
          case 'c': ok = p.Length == 3 && Bit(p[2]); if (ok) { if (p[2] == "1") Press(CTRL); else Lift(CTRL); } break;
          case 'r': ok = p.Length == 3; if (ok) { if (p[2] == "display-changed") RefreshDesktop(true); ReleaseHeld(p[2]); } break;
          case 'v': ok = p.Length == 3 && BitString(p[2], 3); if (ok) Recover(p[2][0] == '1', p[2][1] == '1', p[2][2] == '1'); break;
          case 'h': ok = p.Length == 2; break;
          case 't': ok = dry != null && p.Length == 4 && Pretend(p[2], p[3]); break;
          case '.': ok = p.Length == 2; if (ok) { seq = s; report = BuildReport('b'); } break;
        }
      }
      // Only a line that parsed is proof that main is alive.
      if (ok) { lastLineMs = clock.ElapsedMilliseconds; lastLineTicks = clock.ElapsedTicks; } else bad++;
    }
    if (report != null) Write(report);
  }

  // S1. Its own thread; takes 'gate' and nothing else; never writes to a pipe. Every tick it looks
  // at what is owed; when main has been silent for the interval it lets go of the rest.
  static void DeadmanLoop() {
    while (true) {
      Thread.Sleep(5);
      lock (gate) {
        if (ResolveOwed()) reportDue = 'o';
        if (AnyToRelease()) {
          long now = clock.ElapsedMilliseconds;
          if (now - lastLineMs >= DEADMAN_MS) {
            ReleaseHeld("deadman");
            lastLineMs = now; reportDue = 'd';
          }
        }
      }
    }
  }

  static void ReportLoop() {
    while (true) {
      Thread.Sleep(10);
      string report = null;
      lock (gate) {
        if (reportDue != '\0') { report = BuildReport(reportDue); reportDue = '\0'; }
        else if (clock.ElapsedMilliseconds - lastReportMs >= REPORT_EVERY_MS) report = BuildReport('i');
      }
      if (report != null) Write(report);
    }
  }

  // S4. Observes and passes on. MSLLHOOKSTRUCT.flags is at offset 12 and LLMHF_INJECTED is its
  // bit 0. ANY mouse event without that bit is a hand on the real mouse: a move (WM_MOUSEMOVE
  // 0x0200), a button going down (left 0x0201, right 0x0204, middle 0x0207, X 0x020B) or coming
  // up (left 0x0202, right 0x0205), a wheel (0x020A) or horizontal wheel (0x020E). A hand that
  // clicks without moving has still taken the mouse. It also keeps which buttons the hand is
  // holding, so that no up is ever sent for a drag the person is really doing. No lock, no
  // allocation, no I/O: every mouse event on the machine waits for this to return.
  static IntPtr MouseProc(int code, IntPtr wParam, IntPtr lParam) {
    try {
      if (code >= 0) {
        long message = wParam.ToInt64();
        if ((Marshal.ReadInt32(lParam, 12) & 1) == 0) {
          Interlocked.Exchange(ref physicalAt, EpochMs());
          if (message == 0x0200) Interlocked.Increment(ref movesByHand);
          else if (message == 0x020A || message == 0x020E) Interlocked.Increment(ref wheelsByHand);
          else if (message == 0x0201 || message == 0x0204 || message == 0x0207 || message == 0x020B) Interlocked.Increment(ref clicksByHand);
          if (!sim) {
            if (message == 0x0201) Interlocked.Exchange(ref hand[LEFT], 1);
            else if (message == 0x0202) Interlocked.Exchange(ref hand[LEFT], 0);
            else if (message == 0x0204) Interlocked.Exchange(ref hand[RIGHT], 1);
            else if (message == 0x0205) Interlocked.Exchange(ref hand[RIGHT], 0);
          }
        }
        else if (message == 0x0200) Interlocked.Increment(ref movesInjected);
      }
    } catch { }
    return CallNextHookEx(hook, code, wParam, lParam);
  }
  static void HookLoop() {
    keepHook = new HookProc(MouseProc);
    hook = SetWindowsHookExW(14, keepHook, GetModuleHandleW(null), 0);
    hookReady.Set();
    MSG message;
    while (GetMessageW(out message, IntPtr.Zero, 0, 0) > 0) { }
  }

  static int Awareness() { try { return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()); } catch { return -1; } }
  static void Background(ThreadStart body) { var t = new Thread(body); t.IsBackground = true; t.Start(); }
  static void LetGo(string why) { try { lock (gate) { LastDitch(why); } } catch { } }

  public static int Run(string dryLog) {
    output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
    dry = string.IsNullOrEmpty(dryLog) ? null : dryLog;
    try {
      // Before anything that depends on it: coordinates are physical pixels only when per-monitor aware.
      int before = Awareness();
      try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
      int after = Awareness();

      inputSize = Marshal.SizeOf(typeof(INPUT));
      if (inputSize != (IntPtr.Size == 8 ? 40 : 28)) { Write("F sizeof(INPUT) is " + N(inputSize) + ", not what the Windows headers say; not injecting through a layout that is wrong"); return 64; }

      int pid = Process.GetCurrentProcess().Id;
      // S7: this process's own level, once. UNREADABLE leaves every window above it.
      ownLevel = IntegrityOf((uint)pid);
      AppDomain.CurrentDomain.ProcessExit += delegate { LetGo("exit"); };
      AppDomain.CurrentDomain.UnhandledException += delegate { LetGo("exception"); };

      Background(HookLoop);
      hookReady.WaitOne(1000);
      lastLineMs = clock.ElapsedMilliseconds; lastLineTicks = clock.ElapsedTicks;
      Background(DeadmanLoop);

      Write("H " + N(WIRE) + " " + N(pid) + " " + N(before) + " " + N(after) + " " + (ownLevel >= HIGH_LEVEL ? "1" : "0") + " " + (dry != null ? "1" : "0") + " " + N(inputSize) + " " + (hook != IntPtr.Zero ? "1" : "0"));
      string first;
      lock (gate) { RefreshDesktop(true); first = BuildReport('s'); }
      Write(first);
      Background(ReportLoop);

      var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
      string line;
      while ((line = input.ReadLine()) != null) Handle(line);

      // S1, the keystone: stdin ended, so main is gone or has let go. Release, say so.
      string last;
      lock (gate) { ReleaseHeld("eof"); last = BuildReport('e'); }
      Write(last);
      // And do not leave while an up is owed. Nobody else is left who knows about it: stay,
      // looking again every tick, until Windows says everything this process held is up.
      while (true) {
        lock (gate) { ResolveOwed(); if (!AnyHeld()) break; }
        Thread.Sleep(20);
      }
      return 0;
    } catch (Exception ex) {
      LetGo("exception");
      Write("F " + ex.GetType().Name + ": " + ex.Message.Replace('\r', ' ').Replace('\n', ' '));
      return 70;
    }
  }
}`;

/**
 * The PowerShell that hosts the class: compile it, run it, exit with what it returns. Nothing
 * else. `-Dry <file>` is the dry run. Every string the helper is ever given arrives on stdin and
 * is parsed as numbers and single letters; nothing is evaluated.
 */
export function injectScript(): string {
  return `param([string]$Dry = '')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${INJECT_HELPER_CS}
'@
$code = [SkyInject]::Run($Dry)
exit $code
`;
}
