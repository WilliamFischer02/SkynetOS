/**
 * OsCommand: the only words the injection process understands.
 *
 * One small process is allowed to touch Windows input: the injector (src/inject/), a native helper
 * that lives OUTSIDE Electron's process tree, C# hosted by PowerShell exactly as the desktop
 * helper is (packages/shared/desktop.ts), fed lines on its stdin by main. It decides nothing. The
 * OS control machine (packages/shared/gesture-os.ts) turns hand frames into these commands; main
 * hands them across; the injector turns each into one `SendInput` call. Keeping the vocabulary
 * this small is the point: what can be injected is exactly what is listed here, and it can be read
 * in a minute (docs/13-GESTURE.md § Contract C, docs/07 § Gesture control of the desktop).
 *
 * Why outside Electron, and not koffi in a utility process as first designed: measured 2026-11-29,
 * Electron ends a utility process with main WITHOUT running its handlers (`child.kill()`,
 * `app.quit()` and `app.exit()` all did), so an injector there cannot let go of a button when main
 * dies. A separate process whose stdin closes when main dies can, and does (S1), PROVIDED it is
 * not main's direct child: Node keeps direct children in a kill-on-close job, and a helper spawned
 * that way died before releasing in 19 of 20 hard kills. Spawned through `cmd.exe /c` it is a
 * grandchild, outside the job, and released in 20 of 20 (src/main/services/gesture-inject.ts).
 *
 * THIS FILE IS THE CONTRACT between the machine and the injector. Types and constants only.
 *
 * What is deliberately NOT here: any key but Ctrl (zoom is Ctrl + wheel), text, a window handle, a
 * path, a shell string. A gesture moves a pointer, presses the two mouse buttons, turns the wheel.
 */

export type MouseButton = 'left' | 'right';

/** One wheel notch, as Windows counts it. Fractions are accumulated by the machine, not here. */
export const WHEEL_NOTCH = 120;

/**
 * The dead-man interval. An injector that holds anything down and hears nothing from main for this
 * long releases everything by itself. The worst failure this system has is a stuck mouse button,
 * so the release does not depend on the process that went quiet (docs/13 § Safety, S1).
 */
export const INJECT_DEADMAN_MS = 200;

export type ReleaseReason =
  | 'tracking-lost'
  | 'daemon-silent'
  | 'paused'
  | 'emergency-stop'
  | 'physical-mouse'
  | 'blocked-window'
  | 'display-changed'
  | 'disabled'
  | 'quit'
  | 'deadman';

export type OsCommand =
  /** Absolute position in VIRTUAL-DESKTOP pixels (may be negative left of or above the primary). */
  | { op: 'move'; x: number; y: number }
  | { op: 'button'; button: MouseButton; down: boolean }
  /** Wheel units: 120 is one notch. `dy` positive scrolls up, `dx` positive scrolls right. */
  | { op: 'wheel'; dy: number; dx: number }
  /** Ctrl, for zoom. The only key. */
  | { op: 'ctrl'; down: boolean }
  /**
   * Up for everything THIS injector pressed and has not released. Never a bare button-up: Windows
   * turns a stray right-button-up into a context menu (DefWindowProc makes WM_CONTEXTMENU out of
   * WM_RBUTTONUP), so "release everything, held or not" would open a menu under the cursor at
   * every pause. The injector knows what it holds because it counts what Windows accepted.
   */
  | { op: 'release'; reason: ReleaseReason }
  /**
   * The first command to an injector that replaces a dead one. Main says what the dead one may
   * have been holding; the new one sends up only for those Windows itself still reports down
   * (GetAsyncKeyState), because an injected button stays logically down until an up arrives and
   * the process that pressed it is no longer there to send one.
   */
  | { op: 'recover'; held: HeldState }
  /** Nothing to inject; proves main is alive. Sent every frame while anything is held. */
  | { op: 'heartbeat' };

/** What is held down right now, as the injector last left it. */
export interface HeldState {
  left: boolean;
  right: boolean;
  ctrl: boolean;
}

export const NOTHING_HELD: HeldState = { left: false, right: false, ctrl: false };

/** One display, in virtual-desktop pixels. */
export interface DisplayRect {
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

/** The whole virtual desktop: what MOUSEEVENTF_VIRTUALDESK normalises across. */
export interface VirtualDesktop {
  x: number;
  y: number;
  width: number;
  height: number;
  displays: DisplayRect[];
}

/**
 * What the injector reports back, after every batch and at least ten times a second.
 *
 * `cursor` is READ from Windows (GetCursorPos), never assumed. `physicalAt` is the time of the last
 * mouse event of ANY kind (a move, a button, the wheel) that did NOT carry Windows' injected flag:
 * a low-level mouse hook sees LLMHF_INJECTED on ours and not on a hand's. The machine yields the
 * pointer for a second after it (S4, "the real mouse wins"). A hand that clicks without moving
 * has still taken the mouse.
 */
export interface InjectReport {
  held: HeldState;
  cursor: { x: number; y: number };
  /** `Date.now()` of the last mouse move, press or wheel turn the injector did not make, or null. */
  physicalAt: number | null;
  /**
   * A window the injector cannot be trusted to reach is in front OR under the cursor: one whose
   * integrity level is higher than the injector's own, or that could not be read at all. Windows
   * silently drops input injected into such a window (UIPI) and still reports success, so the
   * injector presses nothing there and the machine releases. Judged by integrity level, not by
   * the elevation flag: several ordinary Windows components run high without it. Shown as
   * "blocked" in the indicator: honest beats mysterious.
   */
  blocked: boolean;
  /**
   * The foreground window is a console or a terminal. A right click PASTES there, and a paste can
   * answer a prompt, so the machine sends no right click while this is true (docs/13 S6). Absent
   * from an older helper, which is read as false.
   */
  console?: boolean;
  desktop: VirtualDesktop;
  /**
   * Since the process started: events Windows accepted, and events that did not go out. `failed`
   * counts `SendInput` refusals AND presses the injector itself refused because the target was
   * untrusted; a refused press is never booked as held.
   */
  sent: number;
  failed: number;
}

/**
 * Virtual-desktop pixels to the 0..65535 range `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`
 * takes. Without the VIRTUALDESK flag the same numbers map onto the primary monitor only, which on
 * a three-display desk is the wrong monitor two times in three.
 */
export function toAbsolute(x: number, y: number, desktop: Pick<VirtualDesktop, 'x' | 'y' | 'width' | 'height'>): { nx: number; ny: number } {
  const clamp = (v: number): number => Math.max(0, Math.min(65535, v));
  const spanX = Math.max(1, desktop.width - 1);
  const spanY = Math.max(1, desktop.height - 1);
  return {
    nx: clamp(Math.round(((x - desktop.x) * 65535) / spanX)),
    ny: clamp(Math.round(((y - desktop.y) * 65535) / spanY))
  };
}

/** The inverse, for checking that a commanded pixel survives the round trip within one pixel. */
export function fromAbsolute(nx: number, ny: number, desktop: Pick<VirtualDesktop, 'x' | 'y' | 'width' | 'height'>): { x: number; y: number } {
  return {
    x: Math.round((nx * Math.max(1, desktop.width - 1)) / 65535) + desktop.x,
    y: Math.round((ny * Math.max(1, desktop.height - 1)) / 65535) + desktop.y
  };
}
