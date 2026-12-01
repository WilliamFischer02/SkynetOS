import type { HandFrame } from '@shared/hand-frame.js';
import { HandSampleBuilder, type WorkbenchHandSample } from '@shared/workbench-hands.js';

/**
 * Live hands for the Workbench: main's side (docs/14-WORKBENCH.md § Presence; docs/13 for the camera).
 *
 * The camera daemon's frames already arrive in main, parsed, for the desktop control machine
 * (services/gesture-os.ts). While the JARVIS window is laid out as the Workbench, every one of those
 * frames is ALSO turned into a `WorkbenchHandSample` (packages/shared/workbench-hands.ts: the palm,
 * its direction, the shared classifier's reading, hand id and side, timestamps) and pushed to that
 * window as the `workbench:hands` event. That is the whole of it.
 *
 * WHO HAS THE HANDS. One of two: `desktop` (the control machine may be armed and may press Windows'
 * buttons) or `workbench`. This module is the only thing that changes the route, and it changes it
 * when the GLOBE goes inside or comes out: the window's Workbench layout going on or off, or (since
 * 2026-11-30) the page's word that its globe is inside in the window as it is, when no display could
 * be filled. One answer, `workbenchHasHands` (packages/shared/workbench-layout.ts), kept by
 * services/hologram-window.ts (`hologramWorkbenchHasHands`); the rule below is the same either way:
 *
 *   - ON: the gesture service is told `workbench` BEFORE the first sample is sent. It lets go of
 *     whatever the desktop machine held, pauses it, and keeps it paused for as long as the route
 *     stands: nothing arms it meanwhile, by button, by sentence or by a shown hand. So a tap inside
 *     the globe can never also be a click on the desktop.
 *   - OFF (the page came out, the window was closed, its display went): the route goes back to
 *     `desktop` and the machine is left PAUSED. Coming out of the globe never arms anything.
 *
 * WHAT THE WORKBENCH NEEDS is the gesture switch ON, because the switch is what runs the camera
 * (docs/13, S5), and nothing else: not the desktop machine armed, not the injector pressing. No
 * Windows input is ever produced from here. This file cannot produce any: it holds no injector and
 * sends one event to one window.
 *
 * WHO RECEIVES IT. `send` is handed in by index.ts and writes to the JARVIS window's webContents
 * alone: not the board, not a remote device, not an agent. There is no channel by which anything can
 * ASK for hands (test/workbench-feed.test.ts holds the allowlists to that).
 *
 * No Electron import: everything it touches is a dependency, so the tests run it with fakes.
 */

export type HandRoute = 'desktop' | 'workbench';

export interface WorkbenchFeedDeps {
  /** One sample, to the JARVIS window and to nothing else. False when it could not be sent (no window, still loading). */
  send(sample: WorkbenchHandSample): boolean;
  /** Tell the gesture service who has the hands (services/gesture-os.ts `setRoute`). */
  setRoute(route: HandRoute): void;
  /** Is the JARVIS window's globe still inside (laid out as the Workbench, or inside in the window as it is)? Asked once a second while feeding. May throw: not knowing is "no". */
  windowHasWorkbench(): boolean;
  log(line: string): void;
}

export interface WorkbenchFeed {
  /** The globe went inside or came out (`hologram:setWorkbench` answered; the page reloaded; a display went; the window closed). */
  follow(on: boolean): void;
  /** One parsed frame from the daemon, with main's monotonic clock. Sent on only while the Workbench has the hands. */
  frame(frame: HandFrame, atMs: number): void;
  route(): HandRoute;
  /** Samples sent, and samples that could not be, since the route last became `workbench`. */
  stats(): { sent: number; unsent: number };
}

/** While feeding, the window's layout is looked at again this often: a window that went without saying so is noticed. */
export const WORKBENCH_RECHECK_MS = 1000;

export function createWorkbenchFeed(deps: WorkbenchFeedDeps): WorkbenchFeed {
  let route: HandRoute = 'desktop';
  const builder = new HandSampleBuilder();
  let checkedAt = Number.NEGATIVE_INFINITY;
  let sent = 0;
  let unsent = 0;

  const follow = (on: boolean): void => {
    const next: HandRoute = on ? 'workbench' : 'desktop';
    if (next === route) return;
    // The service first: by the time a sample leaves, the desktop machine has let go and is paused.
    try { deps.setRoute(next); } catch (err) {
      deps.log(`the gesture service did not take the route ${next}: ${(err as Error).message}`);
      // It could not be told to stand down: then the Workbench does not get the hands either.
      if (next === 'workbench') return;
    }
    route = next;
    builder.reset();
    checkedAt = Number.NEGATIVE_INFINITY;
    sent = 0;
    unsent = 0;
  };

  return {
    follow,
    frame(frame, atMs) {
      if (route !== 'workbench') return;
      if (atMs - checkedAt >= WORKBENCH_RECHECK_MS) {
        checkedAt = atMs;
        let has = false;
        try { has = deps.windowHasWorkbench() === true; } catch { has = false; }
        if (!has) { follow(false); return; }
      }
      let ok = false;
      try { ok = deps.send(builder.build(frame, atMs)); } catch (err) { deps.log(`a hand sample could not be sent: ${(err as Error).message}`); }
      if (ok) sent++; else unsent++;
    },
    route: () => route,
    stats: () => ({ sent, unsent })
  };
}

/* What index.ts and ipc.ts call. One feed for the app, made by index.ts once the windows exist. */

let feed: WorkbenchFeed | null = null;

export function initWorkbenchHands(deps: WorkbenchFeedDeps): WorkbenchFeed {
  feed = createWorkbenchFeed(deps);
  return feed;
}

/** `hologram:setWorkbench` answered, or the JARVIS window closed: the hands follow the globe (`hologramWorkbenchHasHands`). */
export function workbenchHandsFollow(on: boolean): void {
  feed?.follow(on === true);
}

/** Who has the hands: `desktop` until the Workbench takes them. */
export function workbenchHandsRoute(): HandRoute {
  return feed ? feed.route() : 'desktop';
}
