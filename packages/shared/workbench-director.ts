import { accessPriority, type HoloAction, type HoloItem, type HoloKind, type HoloScene } from './holo-scene.js';
import type { OrbitFile, OrbitRing } from './workbench-orbits.js';

/**
 * The small director (docs/14-WORKBENCH.md § The orbit; wave-2 brief § The director): which touches
 * of a file are worth a flight into orbit, and when.
 *
 * William's rule: JARVIS decides what is worth showing and what to skip. The feed's scheduler
 * (activity-events.ts) already chooses ONE thing for the centre and holds it; this decides, of the
 * touches that reach the Workbench, which become a flight. Four rules, each a number below:
 *
 *   SCORE     weight x novelty. Weight is the feed's own priority (a write beats a read, a document
 *             beats a folder). Novelty is 1 for a file not touched lately and falls with every
 *             repeat, recovering over two minutes: the first touch of a file beats its tenth.
 *   COLLAPSE  touches in ONE folder that follow each other within 0.9 s are one burst. The burst
 *             flies one file, the best scored; the rest are counted onto its card (`+7`) and never
 *             take a slot, so forty reads in a folder do not empty the ring of everything else.
 *   CAP       at most two files are in flight at once, launched at least 350 ms apart; and at most
 *             two tendrils reach to files already in orbit. The rest wait in a queue of four, best
 *             first; a fifth displaces the worst, which is counted as skipped.
 *   STALE     a file that has waited four seconds has missed its moment: it joins the ring where it
 *             belongs, without a flight. It was touched; the ring does not pretend otherwise.
 *
 * IT ONLY WATCHES. Nothing here is awaited by anything: `offer` is a bounded bit of arithmetic that
 * returns at once, there is no back-pressure and no callback, and a touch it drops is dropped from
 * the PICTURE, never from the work. The agent's tool call was over before the feed read about it.
 *
 * Pure and timerless. Admissions happen on the simulation's fixed grid (`advanceOrbits`), so the same
 * touches at the same times fly the same files however the frames in between were cut up.
 */

export const DIRECTOR = Object.freeze({
  maxFlights: 2,
  launchGapMs: 350,
  maxLinks: 2,
  /** A touch in the same folder within this of the last one is the same burst. */
  burstGapMs: 900,
  /** A burst is closed after this long, however fast the touches keep coming. */
  burstMaxMs: 6000,
  queue: 4,
  staleMs: 4000,
  /** Novelty recovers with this time constant. */
  noveltyMs: 60_000,
  /** The grid admissions happen on: workbench-sim.ts's fixed step. */
  stepMs: 1000 / 120,
  /** A file created within this long of the touch is new. */
  freshMs: 60_000
});

/** One touch of one file, as the feed reported it. */
export interface Touch {
  file: OrbitFile;
  verb: HoloAction;
  /** The file itself is new (holo-scene.ts `HoloItem.born`). */
  fresh: boolean;
  /** The feed has not said the touch is finished: the file is held at its place until it is. */
  open: boolean;
}

interface Pending extends Touch { score: number; at: number; folder: string; folded: number }
interface Burst { since: number; last: number; rep: string }

/** A touch's weight, 0..1: the feed's own priority (holo-scene.ts `accessPriority`), a write of a document at the top. */
export function touchWeight(kind: HoloKind, verb: HoloAction): number {
  return accessPriority(kind, verb) / 52;
}

/** 1 for a file with no recent touches, falling with each (`heat` is how many, decayed). */
export function noveltyOf(heat: number): number {
  return 1 / (1 + Math.max(0, heat));
}

/** The folder a path is in, as the key bursts are counted by. */
export function folderOf(path: string): string {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const i = p.lastIndexOf('/');
  return i <= 0 ? p : p.slice(0, i);
}

export interface DirectorStats {
  offered: number;
  /** Flew up a spine into orbit. */
  flown: number;
  /** Already in orbit: marked, and (`linked`) reached by a tendril. */
  touched: number;
  linked: number;
  /** Folded into a burst's one flight. */
  collapsed: number;
  /** Pushed out of the queue by better ones. */
  dropped: number;
  /** Waited too long: joined the ring without a flight. */
  stale: number;
}

export class Director {
  /** The grid step admissions have been decided up to. */
  tick = 0;
  /** What the feed is on now: a file admitted while it still is arrives marked as being worked on. */
  focusId: string | null = null;
  private readonly pending: Pending[] = [];
  private readonly heat = new Map<string, { h: number; at: number }>();
  private readonly bursts = new Map<string, Burst>();
  private lastLaunch = -Infinity;
  readonly stats: DirectorStats = { offered: 0, flown: 0, touched: 0, linked: 0, collapsed: 0, dropped: 0, stale: 0 };

  /** How many touches wait for a flight. Never more than `DIRECTOR.queue`. */
  get waiting(): number { return this.pending.length; }
  get clock(): number { return this.tick * DIRECTOR.stepMs; }

  reset(): void {
    this.pending.length = 0;
    this.heat.clear();
    this.bursts.clear();
    this.lastLaunch = -Infinity;
    this.focusId = null;
  }

  /** This file's score now, and one more touch of it counted. */
  private score(file: OrbitFile, verb: HoloAction, t: number): number {
    const was = this.heat.get(file.id);
    const h = was ? was.h * Math.exp(-(t - was.at) / DIRECTOR.noveltyMs) : 0;
    this.heat.delete(file.id);
    this.heat.set(file.id, { h: h + 1, at: t });
    // Bounded: the least recently touched is forgotten first.
    if (this.heat.size > 96) this.heat.delete(this.heat.keys().next().value!);
    return touchWeight(file.kind, verb) * noveltyOf(h);
  }

  /**
   * A touch from the feed, at simulation time `t`. Returns at once, always: the touch is acted on
   * now (a file already in orbit), queued for a flight, folded into its folder's burst, or skipped.
   */
  offer(touch: Touch, t: number, ring: OrbitRing): void {
    this.stats.offered++;
    // With nothing waiting the grid was being skipped over: it is taken up again from now, so nothing is launched in the past.
    if (!this.pending.length) this.tick = Math.max(this.tick, Math.floor(t / DIRECTOR.stepMs));
    const { file, verb } = touch;
    const score = this.score(file, verb, t);
    const slot = ring.slotOf(file.id);
    if (slot >= 0) {
      // Already one of the eight: no flight to give. It is marked, and a tendril reaches to it if two are not out already.
      const link = ring.links(t) < DIRECTOR.maxLinks;
      ring.touch(slot, t, verb, touch.fresh, link, file.id === this.focusId || touch.open);
      this.stats.touched++;
      if (link) this.stats.linked++;
      return;
    }
    const again = this.pending.find((p) => p.file.id === file.id);
    if (again) { again.verb = verb; again.fresh = again.fresh || touch.fresh; again.open = touch.open; again.score = Math.max(again.score, score); return; }

    const folder = folderOf(file.path);
    const burst = this.bursts.get(folder);
    if (burst && t - burst.last <= DIRECTOR.burstGapMs && t - burst.since <= DIRECTOR.burstMaxMs) {
      burst.last = t;
      const rep = this.pending.find((p) => p.file.id === burst.rep);
      if (rep) {
        // Still waiting: the better of the two flies, and carries the count.
        this.stats.collapsed++;
        if (score > rep.score) { rep.file = file; rep.verb = verb; rep.fresh = touch.fresh; rep.open = touch.open; rep.score = score; burst.rep = file.id; }
        rep.folded++;
        return;
      }
      const flew = ring.slotOf(burst.rep);
      if (flew >= 0) { this.stats.collapsed++; ring.fold(flew, 1); return; }
      // Its one flight has come and gone from the ring: this is a burst of its own.
    }
    this.bursts.delete(folder);
    this.bursts.set(folder, { since: t, last: t, rep: file.id });
    if (this.bursts.size > 32) this.bursts.delete(this.bursts.keys().next().value!);

    const entry: Pending = { ...touch, score, at: t, folder, folded: 0 };
    if (this.pending.length >= DIRECTOR.queue) {
      let worst = -1;
      let low = score;
      for (let i = 0; i < this.pending.length; i++) if (this.pending[i]!.score < low) { low = this.pending[i]!.score; worst = i; }
      this.stats.dropped++;
      if (worst < 0) return;
      this.pending.splice(worst, 1);
    }
    this.pending.push(entry);
  }

  /** Forget what is waiting for files the feed no longer lists. */
  retain(keep: (id: string) => boolean): void {
    for (let i = this.pending.length - 1; i >= 0; i--) if (!keep(this.pending[i]!.file.id)) this.pending.splice(i, 1);
  }

  /** One grid step at simulation time `t`: at most one launch, and whatever has gone stale. */
  step(t: number, ring: OrbitRing): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i]!;
      if (t - p.at <= DIRECTOR.staleMs) continue;
      this.pending.splice(i, 1);
      this.stats.stale++;
      const slot = ring.admit(p.file, t, { flight: false, verb: p.verb, fresh: p.fresh, active: p.file.id === this.focusId });
      if (p.folded) ring.fold(slot, p.folded);
    }
    if (!this.pending.length || ring.flights >= DIRECTOR.maxFlights || t - this.lastLaunch < DIRECTOR.launchGapMs) return;
    let best = 0;
    for (let i = 1; i < this.pending.length; i++) {
      const a = this.pending[i]!, b = this.pending[best]!;
      if (a.score > b.score || (a.score === b.score && a.at < b.at)) best = i;
    }
    const p = this.pending.splice(best, 1)[0]!;
    const slot = ring.admit(p.file, t, { flight: true, verb: p.verb, fresh: p.fresh, open: p.open, active: p.file.id === this.focusId || p.open });
    if (p.folded) ring.fold(slot, p.folded);
    this.lastLaunch = t;
    this.stats.flown++;
  }
}

/**
 * Bring the ring and the director to simulation time `t`. While anything waits, admissions are
 * decided on the fixed grid, one step at a time; with nothing waiting the grid is skipped over,
 * since every life in the ring is read straight off the clock.
 */
export function advanceOrbits(ring: OrbitRing, director: Director, t: number): void {
  const step = DIRECTOR.stepMs;
  if (t < director.clock) director.tick = Math.floor(t / step);
  while (director.waiting > 0 && (director.tick + 1) * step <= t) {
    director.tick++;
    ring.advanceTo(director.clock);
    director.step(director.clock, ring);
  }
  if ((director.tick + 1) * step <= t) director.tick = Math.floor(t / step);
  ring.advanceTo(t);
}

/* ────────────────────────── what HE chooses ────────────────────────── */

/**
 * He chose a file on the wall, or a card: its card comes up, by the ring's own machinery. Returns the slot.
 *
 *   - One of the eight already: a tendril reaches to it from its place on the wall, and it is marked
 *     as touched now (so it is not the next to go home). What it is doing is left as it is.
 *   - Not one of them: it is admitted with a FLIGHT (reach, latch, pull), the oldest idle one going
 *     home if all eight are taken. It arrives idle: nothing is happening to it; he is looking at it.
 *
 * The director's caps and its queue are NOT asked: those are for what JARVIS touches, of which there
 * can be forty a second. This is one act of the owner's own hand, and it is answered at once.
 * Nothing is read by this, here or anywhere: the card shows what the feed sent for the file, or says
 * it has not been opened here (workbench-cards.ts `excerptOf`).
 */
export function summonFile(ring: OrbitRing, file: OrbitFile, t: number): number {
  const slot = ring.slotOf(file.id);
  if (slot >= 0) {
    ring.touch(slot, t, ring.verb(slot), false, true, ring.active(slot));
    return slot;
  }
  return ring.admit(file, t, { flight: true, verb: 'read', fresh: false, open: false, active: false });
}

/* ────────────────────────── from the feed's scene to touches ────────────────────────── */

/** What the last scene said, so the next one can be read as a change. */
export interface SceneFeed {
  seen: boolean;
  focusId: string | null;
  focusSince: number;
  filter: string | null;
}

export function createSceneFeed(): SceneFeed {
  return { seen: false, focusId: null, focusSince: 0, filter: null };
}

export function fileOf(item: HoloItem): OrbitFile {
  const file: OrbitFile = { id: item.id, name: item.name, path: item.path, kind: item.kind, lat: item.lat, lon: item.lon };
  if (item.moon) file.moon = item.moon;
  return file;
}

/** The file was created within a minute of the touch: main read its birth time, or the path was not there yet when a write to it was announced. */
export function isFresh(item: HoloItem, at: number): boolean {
  return typeof item.born === 'number' && Number.isFinite(item.born) && at - item.born <= DIRECTOR.freshMs && item.born - at <= DIRECTOR.freshMs;
}

/**
 * One scene from the feed (`hologram:scene`), at simulation time `t`: the only thing this layer is
 * ever fed in the running app.
 *
 *   - The first scene, and any scene under a different session filter, is a STATE, not an event:
 *     the eight most recent files are simply there, and what the feed no longer lists is simply gone.
 *   - After that, a new focus is a touch (the feed's `action` is what was done), and the focus moving
 *     on is the end of it.
 */
export function feedScene(feed: SceneFeed, scene: HoloScene, t: number, ring: OrbitRing, director: Director, held: string | null = null): void {
  const focus = scene.focus;
  const nextId = focus?.item.id ?? null;
  const filter = scene.filter ?? null;
  if (!feed.seen || filter !== feed.filter) {
    const listed = new Set(scene.orbit.map((i) => i.id));
    if (nextId) listed.add(nextId);
    // What HE chose stays while it is chosen, whatever the feed lists: `held` is the selected file (orbit-layer.ts `summon`).
    if (held) listed.add(held);
    ring.retain((id) => listed.has(id), t);
    director.retain((id) => listed.has(id));
    director.focusId = nextId;
    // Most recent first in the scene; admitted oldest first, so the ring's own order is the feed's.
    const recent: HoloItem[] = [];
    if (focus) recent.push(focus.item);
    for (const item of scene.orbit) if (recent.length < 8 && !recent.some((r) => r.id === item.id)) recent.push(item);
    for (let i = recent.length - 1; i >= 0; i--) {
      const item = recent[i]!;
      const active = item.id === nextId;
      if (ring.slotOf(item.id) >= 0) { if (active) ring.touch(ring.slotOf(item.id), t, focus!.action, false, false, true); else ring.settle(item.id, t); continue; }
      ring.admit(fileOf(item), t, { flight: false, verb: active ? focus!.action : 'read', fresh: active && isFresh(item, focus!.since), active });
    }
    feed.seen = true;
    feed.filter = filter;
    feed.focusId = nextId;
    feed.focusSince = focus?.since ?? 0;
    return;
  }
  if (feed.focusId && feed.focusId !== nextId) ring.settle(feed.focusId, t);
  director.focusId = nextId;
  if (focus && (nextId !== feed.focusId || focus.since !== feed.focusSince)) {
    director.offer({ file: fileOf(focus.item), verb: focus.action, fresh: isFresh(focus.item, focus.since), open: false }, t, ring);
  }
  feed.focusId = nextId;
  feed.focusSince = focus?.since ?? 0;
}
