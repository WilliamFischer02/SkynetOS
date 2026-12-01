/**
 * The quit WAITS for the injector (docs/13 § Safety, S1: a button is never left down).
 *
 * While a gesture daemon or an injector exists the first quit is held: a `release` is written, the
 * injector's dispose is awaited (its stdin closes, the helper lets go of anything it holds and
 * leaves), the daemon is stopped; then the quit is asked for again and goes through. With gesture
 * control off this does nothing at all. The wait is bounded: a helper that will not leave is killed
 * by its owner after 3 s, and nothing here holds the quit past `QUIT_HOLD_MS`. If main dies instead
 * of quitting, the helper's stdin closes all the same and it releases by itself.
 *
 * This was written inline in index.ts on 2026-11-29. It moved here, unchanged, on 2026-11-30 when
 * the console arrived (docs/12), because the console brought a second way to quit, closing its
 * window, and a board that only hides when it is closed unless the app is quitting; the two orders
 * are now run against this function in test/quit-hold.test.ts. No Electron in this file: index.ts
 * hands in `app.quit` and the gesture service's two functions.
 */

export interface QuitHoldDeps {
  /** A daemon or an injector exists (`gestureOsActive`, services/gesture-os.ts). */
  active(): boolean;
  /** Release first, then the injector's dispose AWAITED, then the daemon's stop (`shutdownGestureOs`). */
  shutdown(): Promise<void>;
  /** Ask the app to quit again (`app.quit()`). */
  quit(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  log(line: string): void;
}

/** The longest a quit is held. The injector's owner kills a helper that will not leave after 3 s. */
export const QUIT_HOLD_MS = 5000;

export type QuitHoldPhase = 'idle' | 'waiting' | 'done';

export interface QuitHold {
  /** The handler for Electron's `before-quit`. Prevents the quit while the injector is let go of. */
  beforeQuit(event: { preventDefault(): void }): void;
  phase(): QuitHoldPhase;
}

export function createQuitHold(deps: QuitHoldDeps): QuitHold {
  let phase: QuitHoldPhase = 'idle';
  return {
    phase: () => phase,
    beforeQuit(event) {
      if (phase === 'done' || !deps.active()) return;
      event.preventDefault();
      // A second ask while waiting (the console closed during a tray quit) starts nothing new.
      if (phase === 'waiting') return;
      phase = 'waiting';
      const finish = (): void => {
        if (phase === 'done') return;
        phase = 'done';
        deps.quit();
      };
      const backstop = deps.setTimer(finish, QUIT_HOLD_MS);
      void deps.shutdown()
        .catch((err: unknown) => deps.log(`shutdown failed: ${(err as Error).message}`))
        .finally(() => { deps.clearTimer(backstop); finish(); });
    }
  };
}
