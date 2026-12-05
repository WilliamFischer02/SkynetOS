import type { WorldSnapshot } from '@shared/workbench-slots.js';

/**
 * The Workbench's map: main's side of the push (docs/14-WORKBENCH.md § The world, the seam).
 *
 * The map itself is the store's (services/globe-atlas-store.ts): one slot per file, kept on disk,
 * with what the disk last said of each path. This module decides only WHEN the JARVIS window is sent
 * it, as the `workbench:world` event, and it always sends the whole of it, exactly as the store
 * returns it (`worldSnapshot()`): nothing here makes up, filters or rewrites an entry.
 *
 * WHEN (since 2026-12-05). While the JARVIS window is open, inside or not: the map is the globe's
 * land outside too (docs/14 § Islands and inks, "one land"). index.ts hands in `windowHasWorkbench`
 * as "the window exists", and a page that has loaded asks for it (`workbenchWorldLoaded`). Until then:
 *
 * WHEN (2026-11-30). Only while the GLOBE IS INSIDE: the JARVIS window laid out as the Workbench, OR its page's
 * word that the globe went inside in the window as it is, because no display could be filled. That
 * is one fact, the same one the hands follow (services/hologram-window.ts
 * `hologramWorkbenchHasHands()`), and it reaches this module through `windowHasWorkbench`: until
 * 2026-11-30 the map followed the fullscreen layout alone, and a globe inside in the ordinary window
 * had hands and an empty wall. `layout(on)` is what the answer to `hologram:setWorkbench` calls: the
 * map is followed when the layout is on or that fact says the globe is inside, whichever.
 *
 *   - ON ENTERING (`hologram:setWorkbench` answered on, and again every time it is asked for again:
 *     a page that was reloaded, a move to another display): the map, at once.
 *   - WHEN A SLOT CHANGES HANDS (a file claimed one, one gave way, a repo became a country): looked
 *     for once a second by the store's own revision number, so a burst of changes is one message.
 *     Never per frame, and never when nothing changed.
 *   - THE DISK: every three seconds the store is asked to look again at the paths whose answer is
 *     oldest (`refreshWorldFlags()`: which still resolve, which are folders; none asked twice within
 *     a minute). Only an answer that CHANGED sends the map again. A path that no longer resolves
 *     stays on the map and is drawn broken; it is never removed here.
 *
 * A map that could not be sent (no window, the page still loading) is sent on the next look.
 *
 * WHO RECEIVES IT. `send` is handed in by index.ts and writes to the JARVIS window's webContents
 * alone: not the board, not a remote device, not an agent. It is an event: there is no channel by
 * which anything can ASK for the map (test/workbench-feed.test.ts holds the allowlists to that).
 *
 * No Electron import: everything it touches is a dependency, so the tests run it with fakes.
 */

export interface WorkbenchWorldDeps {
  /** The whole map, as the store has it now (`worldSnapshot()`). */
  snapshot(): WorldSnapshot;
  /** Changes whenever the map or what is known of its paths changes (`worldRev()`). */
  rev(): number;
  /** Ask the disk about the paths whose answer is oldest (`refreshWorldFlags()`). Resolves to how many answers changed. */
  refreshFlags(): Promise<number>;
  /** One map, to the JARVIS window and to nothing else. False when it could not be sent (no window, still loading). */
  send(snapshot: WorldSnapshot): boolean;
  /**
   * Is the globe inside: the JARVIS window laid out as the Workbench, or inside in the window as it
   * is (`hologramWorkbenchHasHands()`)? Asked at every look, and by `layout`. May throw: not knowing is "no".
   */
  windowHasWorkbench(): boolean;
  setTicker(fn: () => void, ms: number): unknown;
  clearTicker(handle: unknown): void;
  log(line: string): void;
}

export interface WorkbenchWorld {
  /** Follow the map, or stop: the caller knows which (the window closed; the globe's one fact changed). */
  follow(on: boolean): void;
  /**
   * `hologram:setWorkbench` was answered, and this is whether the window's layout is on. The layout
   * off is not the globe out: it may be inside in the window as it is. So the map is followed when
   * the layout is on OR `windowHasWorkbench` says the globe is inside.
   */
  layout(on: boolean): void;
  following(): boolean;
  /** Maps sent, and maps that could not be, since the layout last went on. */
  stats(): { sent: number; unsent: number };
}

/** While the Workbench has the window, the map's revision is looked at this often. */
export const WORLD_CHECK_MS = 1000;
/** And the disk is asked about the oldest answers once in this many looks: every three seconds. */
export const WORLD_FLAGS_EVERY = 3;

export function createWorkbenchWorld(deps: WorkbenchWorldDeps): WorkbenchWorld {
  let following = false;
  let ticker: unknown = null;
  /** The revision the window was last sent; null when it has not been sent the map as it stands. */
  let sentRev: number | null = null;
  let looks = 0;
  let asking = false;
  let sent = 0;
  let unsent = 0;

  const push = (): void => {
    let ok = false;
    let rev: number | null = null;
    try {
      rev = deps.rev();
      ok = deps.send(deps.snapshot());
    } catch (err) {
      deps.log(`the map could not be sent: ${(err as Error).message}`);
    }
    if (ok) { sentRev = rev; sent++; } else { sentRev = null; unsent++; }
  };

  /** Send the map if the window does not have it as it now stands. */
  const sync = (): void => {
    let rev: number | null = null;
    try { rev = deps.rev(); } catch { rev = null; }
    if (sentRev === null || rev !== sentRev) push();
  };

  const askDisk = (): void => {
    if (asking) return;
    asking = true;
    let asked: Promise<number>;
    try { asked = deps.refreshFlags(); } catch (err) {
      asking = false;
      deps.log(`the disk could not be asked about the map: ${(err as Error).message}`);
      return;
    }
    void asked.then(
      (changed) => { asking = false; if (following && changed > 0) sync(); },
      (err: unknown) => { asking = false; deps.log(`the disk could not be asked about the map: ${(err as Error).message}`); }
    );
  };

  const follow = (on: boolean): void => {
    if (!on) {
      if (!following) return;
      following = false;
      if (ticker !== null) deps.clearTicker(ticker);
      ticker = null;
      sentRev = null;
      return;
    }
    if (!following) {
      following = true;
      looks = 0;
      sent = 0;
      unsent = 0;
      ticker = deps.setTicker(look, WORLD_CHECK_MS);
    }
    // Entered, or asked for again (a reloaded page, another display): the whole map, now.
    push();
    askDisk();
  };

  /** The globe's one fact, asked safely. */
  const inside = (): boolean => {
    try { return deps.windowHasWorkbench() === true; } catch { return false; }
  };

  function look(): void {
    if (!following) return;
    if (!inside()) { follow(false); return; }
    sync();
    if (++looks % WORLD_FLAGS_EVERY === 0) askDisk();
  }

  return {
    follow,
    layout: (on) => follow(on === true || inside()),
    following: () => following,
    stats: () => ({ sent, unsent })
  };
}

/* What index.ts and ipc.ts call. One for the app, made by index.ts once the windows exist. */

let world: WorkbenchWorld | null = null;

export function initWorkbenchWorld(deps: WorkbenchWorldDeps): WorkbenchWorld {
  world = createWorkbenchWorld(deps);
  return world;
}

/**
 * `hologram:setWorkbench` answered (ipc.ts hands this the layout's `on`): the map follows the GLOBE,
 * which is inside when the layout is on or when the page has said so in the window as it is.
 */
export function workbenchWorldFollow(on: boolean): void {
  world?.layout(on === true);
}

/**
 * ONE LAND (2026-12-05, docs/14 § Islands and inks): the JARVIS page has loaded. The map is the
 * globe's land outside too, so it is followed from now, inside or not.
 */
export function workbenchWorldLoaded(): void {
  world?.follow(true);
}
