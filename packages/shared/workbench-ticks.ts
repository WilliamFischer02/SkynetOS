import type { AgentsReport } from './workbench-agents.js';

/**
 * The wrist inside the Workbench (docs/14-WORKBENCH-IDEAS § 4 Sound and the wrist): which of the
 * Workbench's own events tick the watch, with which pattern, how often, and when not at all. Until
 * 2026-11-30 a tap inside the globe had no tick: the desktop machine is paused in there, and it was
 * the only thing that ever asked for one.
 *
 * THE WATCH PLAYS THREE PATTERNS (docs/13 Contract B): `tick` (20 ms), `double`, `long` (400 ms),
 * each at a strength of 1..255. This file uses exactly those; a fourth is a change to the watch's
 * own program and to that contract, and is not made here.
 *
 * ── What ticks ───────────────────────────────────────────────────────────────────────────────────
 *
 *   FEELS confirm what his own HAND just did. Short, single, and only for a hand: a mouse click and
 *   a key are felt in the fingers that made them.
 *
 *     select       a two-finger tap landed on a file                     tick, at his strength
 *     grab         two fingers took hold of the globe                    tick, at his strength
 *     detent       a grid line passed the middle of the view in his hand tick, SOFT (under half)
 *     ring-open    the held fist opened the options ring                 tick, at his strength
 *     ring-choice  an arc of the ring was taken                          tick, at his strength
 *     refuse       a tap on nothing; a fist with nothing to open the     double
 *                  ring on; an arc a hand may not take
 *
 *   ONE MESSAGE tells him something he did not cause, and so has a rhythm of its own:
 *
 *     wait         an agent has BEGUN to wait for him (a new wait, never  long
 *                  one that was already there when he came in)
 *
 *   NOTHING ELSE. Not pointing, not the ray taking a pin, not an orb moving, not a card flying, not
 *   an agent's ordinary reads and writes (§ What stays silent): a wrist that ticks for everything is
 *   switched off within the hour.
 *
 * ── When not ─────────────────────────────────────────────────────────────────────────────────────
 *
 *   - NO WATCH, NO TICK. Camera only is a valid mode (docs/13 S11). Nothing is asked of the daemon
 *     unless the newest frame says a watch is streaming, and that word is believed for a second.
 *   - ONLY WHILE THE WORKBENCH HAS THE HANDS (the route, src/main/services/workbench-hands.ts), and
 *     not in the first `handoverMs` after it took them.
 *   - A HARD CEILING: never more than `ceiling` in any second, whatever is asked. Two ticks are never
 *     nearer than `gapMs`, so a run of them is separate ticks and not a buzz.
 *   - DETENTS are at most one every `detentGapMs`: a fast spin is a purr. They stop when the watch's
 *     link is slow (a tick that arrives late is worse than none) or its battery is low; the rest go on.
 *   - WHILE THE MICROPHONE IS OPEN OR JARVIS IS SPEAKING, feels are dropped, and a message waits for
 *     the end (for `waitHoldMs` at most; then it is news no longer).
 *   - A message is at most one every `messageGapMs`, and nothing follows it for `afterLongMs`: a
 *     tick inside a long buzz would be lost in it.
 *
 * ── Never mistaken for the desktop machine's ─────────────────────────────────────────────────────
 *
 * The desktop machine asks for one thing, a `tick` at his strength, when a hand presses Windows'
 * button (services/gesture-os.ts: a click, the start of a drag, a right click). The Workbench's
 * differ from it in three ways, and the first is the one that holds:
 *
 *   1. THEY CAN NEVER HAPPEN IN THE SAME STRETCH OF TIME. The desktop machine ticks only while it is
 *      armed, and it is paused, released and kept paused for as long as the Workbench has the hands
 *      and left paused when the Workbench gives them back. These ticks are sent ONLY while the
 *      Workbench has the hands (asked again at the moment of sending, never remembered), not in the
 *      first 300 ms of having them, and nothing waits across the hand-back. So a tick felt inside
 *      the globe is the globe's, and a tick felt outside it is Windows being pressed: where he is
 *      says which, and the frame says where he is.
 *   2. Most of what the Workbench sends the desktop never sends: the detent is a `tick` at under half
 *      strength, the refusal is a `double`, the message is a `long`.
 *   3. The taps that are left (select, grab, the ring) are the SAME short tick on purpose: it is the
 *      same hand doing the same thing, being told "taken". Telling those apart by feel alone would
 *      need a fourth pattern on the watch.
 *
 * Pure and timerless: every decision is made from the time it is handed.
 *
 * ── THE WAY FROM THE WINDOW TO MAIN (the integrators' to add; specified here) ────────────────────
 *
 *   name      `hologram:tick`. A CHANNEL, named as the JARVIS window's own channels are (`workbench:*`
 *             are main's events TO the window; test/workbench-feed.test.ts holds "the only Workbench
 *             channel is the layout" by that name, and what that test is FOR still holds: nothing can
 *             ask main for hands, and this channel returns one boolean and nothing about a hand).
 *   payload   one string, one of `WINDOW_TICK_KINDS`: 'select' | 'grab' | 'detent' | 'ring-open' |
 *             'ring-choice' | 'refuse'. Checked in main with `isWindowTick`; anything else is refused.
 *             `wait` is never a window's to ask for.
 *   answer    boolean: a haptic was handed to the daemon.
 *   window    the JARVIS window alone: in HOLOGRAM_ALLOWED and in no other list (not AGENT_METHODS,
 *             REMOTE_METHODS, VOICE_METHODS, VISION_*, CONFIRM_ALLOWED), and the handler refuses any
 *             sender that is not that window's webContents, as `vision:report` refuses every other.
 *   limit     in main, before anything is read: forty a second, eight at once
 *             (services/workbench-ticks.ts `REQUESTS_PER_SECOND`, `REQUESTS_BURST`); then the governor
 *             above: eight haptics a second at the very most.
 *   class     src/renderer/ui/armedConfirm.ts ARMED_EXEMPT, kind `page`:
 *               'hologram:tick': 'page: the Workbench saying one of its own hand events happened, so
 *                the wrist may tick; no control sends it, it opens, writes and grants nothing, and main
 *                sends nothing while the desktop has the hands'
 *             Why exempt: it destroys, discards and grants nothing (the daemon's `haptic` is not
 *             input), no button ends in it, and while hands are ARMED the route is the desktop's, where
 *             main answers false.
 *
 * IN THE WINDOW (src/renderer/hologram/workbench.ts and useWorkbench.ts):
 *   tick: ((kind: WindowTickKind) => void) | null = null;       // set by useWorkbench to the channel
 *   in `hand()`, for each action `a` a hand made, with `under` the file under the ray before `act(a)`:
 *     select                 tickFor({ what: 'select', by: 'hand', on: under !== null })
 *     rotate, phase grab     tickFor({ what: 'grab', by: 'hand' })
 *     context                tickFor({ what: 'ring', by: 'hand', opened: this.selection.context })
 *     expand refused         tickFor({ what: 'limit', by: 'hand' })
 *   an arc of the ring taken (workbench-ring.ts)   tickFor({ what: 'choice', by, locked })
 *   once a frame, in `step()`:   if (this.motion.takeDetents() > 0) this.tick?.('detent');
 *   and the frame's wrist mark:  motion.input.wrist = wristOf(status.watch)   // GestureOsStatus.watch
 */

/** Everything that can tick, in the order of the table above. */
export const TICK_KINDS = ['select', 'grab', 'detent', 'ring-open', 'ring-choice', 'refuse', 'wait'] as const;
export type TickKind = (typeof TICK_KINDS)[number];

/** What the JARVIS window may ask for: its own hand's feels. `wait` is main's to notice, never a window's to claim. */
export const WINDOW_TICK_KINDS = ['select', 'grab', 'detent', 'ring-open', 'ring-choice', 'refuse'] as const;
export type WindowTickKind = (typeof WINDOW_TICK_KINDS)[number];

export function isWindowTick(value: unknown): value is WindowTickKind {
  return typeof value === 'string' && (WINDOW_TICK_KINDS as readonly string[]).includes(value);
}

/** The watch's own patterns (packages/shared/hand-frame.ts `DaemonRequest`). */
export type HapticPattern = 'tick' | 'double' | 'long';

export interface TickRule {
  pattern: HapticPattern;
  /** `his`: `gesture.watch.hapticStrength`, or the pattern's own when he has set none. `soft`: `softShare` of that. `own`: the pattern's own, always. */
  strength: 'his' | 'soft' | 'own';
  /** A feel confirms his own action; a message is news. */
  class: 'feel' | 'message';
  /** No two of this kind nearer than this, ms. */
  gapMs: number;
}

export const WB_TICKS = Object.freeze({
  /** THE HARD CEILING: at most this many haptics in any 1000 ms. */
  ceiling: 8,
  /** No two haptics of any kind nearer than this: a `tick` is 20 ms long, and two that touch are a buzz. */
  gapMs: 45,
  /** *start*. Detents: at most six a second (§ 20). */
  detentGapMs: 166,
  /** *start*. One message every two seconds at most (§ 4 Limits). */
  messageGapMs: 2000,
  /** Nothing for this long after a `long` begins: it lasts 400 ms. */
  afterLongMs: 460,
  /** A message that fell while he was speaking or being spoken to waits this long for the end, and no longer. */
  waitHoldMs: 10_000,
  /** Nothing in the first of this after the Workbench took the hands. */
  handoverMs: 300,
  /** A frame's word on the watch is believed this long (services/gesture-os.ts `WATCH_FRESH_MS`: the same). */
  watchFreshMs: 1000,
  /** *start*. Over this link delay, ms, or under this battery, percent: detents stop (§ 20 Risk, § 4 Battery). */
  detentMaxDelayMs: 60,
  detentMinBattery: 15,
  /** A soft tick is this share of his strength. The watch's own `tick` is 128 of 255. */
  softShare: 0.45,
  tickOwnStrength: 128
});

export const TICK_RULES: { readonly [K in TickKind]: TickRule } = Object.freeze({
  select: { pattern: 'tick', strength: 'his', class: 'feel', gapMs: 60 },
  grab: { pattern: 'tick', strength: 'his', class: 'feel', gapMs: 60 },
  detent: { pattern: 'tick', strength: 'soft', class: 'feel', gapMs: WB_TICKS.detentGapMs },
  'ring-open': { pattern: 'tick', strength: 'his', class: 'feel', gapMs: 60 },
  'ring-choice': { pattern: 'tick', strength: 'his', class: 'feel', gapMs: 60 },
  refuse: { pattern: 'double', strength: 'his', class: 'feel', gapMs: 250 },
  wait: { pattern: 'long', strength: 'own', class: 'message', gapMs: WB_TICKS.messageGapMs }
});

/** The strength to send, 1..255, or null for "the pattern's own" (then none is sent, and the watch uses its own). */
export function tickStrength(kind: TickKind, his: number | null): number | null {
  const rule = TICK_RULES[kind];
  if (rule.strength === 'own') return null;
  const set = typeof his === 'number' && Number.isFinite(his) ? Math.min(255, Math.max(1, Math.round(his))) : null;
  if (rule.strength === 'his') return set;
  return Math.max(1, Math.round((set ?? WB_TICKS.tickOwnStrength) * WB_TICKS.softShare));
}

/* ────────────────────────── the Workbench's events, and which of them tick ────────────────────────── */

/** Who did it. Only a hand is told on the wrist. */
export type TickBy = 'hand' | 'mouse' | 'key' | 'voice';

/**
 * What happened in the Workbench, as far as the wrist could care. The controller makes one of these
 * where the thing happens (beside the sound's own event), and `tickFor` says whether it ticks.
 */
export type WorkbenchTickEvent =
  /** A select was carried out. `on`: it landed on a file (on the wall or a card). False: on nothing. */
  | { what: 'select'; by: TickBy; on: boolean }
  /** The globe was taken hold of. */
  | { what: 'grab'; by: TickBy }
  /** A grid line passed the middle of the view while the globe was held. */
  | { what: 'detent'; by: TickBy }
  /** The options ring was asked for. `opened`: it opened. False: there was nothing to open it on. */
  | { what: 'ring'; by: TickBy; opened: boolean }
  /** An arc of the ring was taken. `locked`: it is one a hand may not take (workbench-deeds.ts), and was not. */
  | { what: 'choice'; by: TickBy; locked: boolean }
  /** The sphere is already as large, or as small, as it goes. */
  | { what: 'limit'; by: TickBy }
  /** Everything that stays silent, named so that saying so is a decision: the ray moving, taking a pin, leaving it; the globe let go of; an orb or a card moving. */
  | { what: 'point' | 'hover' | 'release' | 'orb' | 'card'; by: TickBy };

/** Which tick an event is, or null: it stays silent. Total over the union. */
export function tickFor(event: WorkbenchTickEvent): WindowTickKind | null {
  if (event.by !== 'hand') return null;
  switch (event.what) {
    case 'select': return event.on ? 'select' : 'refuse';
    case 'grab': return 'grab';
    case 'detent': return 'detent';
    case 'ring': return event.opened ? 'ring-open' : 'refuse';
    case 'choice': return event.locked ? 'refuse' : 'ring-choice';
    case 'limit': return 'refuse';
    case 'point': case 'hover': case 'release': case 'orb': case 'card': return null;
  }
}

/* ────────────────────────── the watch, as a frame describes it ────────────────────────── */

/** As much of `FrameWatch` (hand-frame.ts) or of `GestureOsStatus.watch` as this needs. */
export interface WatchWord {
  rateHz: number;
  delayMs: number;
  battery: number | null;
}

/** Is that a watch that is streaming? A block with no samples arriving is not. */
export function watchStreams(watch: WatchWord | null | undefined): boolean {
  return !!watch && Number.isFinite(watch.rateHz) && watch.rateHz > 0;
}

/** Are detents on for it? Not on a slow link, not on a low battery. */
export function detentsOn(watch: WatchWord | null | undefined): boolean {
  if (!watch || !watchStreams(watch)) return false;
  if (!(watch.delayMs <= WB_TICKS.detentMaxDelayMs)) return false;
  return watch.battery === null || watch.battery >= WB_TICKS.detentMinBattery;
}

/**
 * The wrist, as the frame draws it (workbench-motion.ts `MotionInput.wrist`): 0 no watch is
 * streaming, 1 it ticks, 2 it is there and detents are off. The window reads the watch from
 * `GestureOsStatus.watch`; main reads it from the frames. One rule for both.
 */
export function wristOf(watch: WatchWord | null | undefined): 0 | 1 | 2 {
  return !watchStreams(watch) ? 0 : detentsOn(watch) ? 1 : 2;
}

/* ────────────────────────── the governor ────────────────────────── */

/** Why a tick was not sent. `sent` is not a refusal. */
export type TickVerdict =
  | 'sent' | 'held' | 'not-a-tick' | 'not-in-workbench' | 'handover' | 'no-watch' | 'quiet' | 'detents-off' | 'too-soon' | 'ceiling' | 'after-long';

export interface TickFacts {
  /** The Workbench has the hands, now. */
  workbench: boolean;
  /** The microphone is open or JARVIS is speaking. */
  quiet: boolean;
}

export interface TickDecision {
  verdict: TickVerdict;
  /** Set when `verdict` is `sent`: what to ask the daemon for. */
  pattern: HapticPattern | null;
  strengthOf: TickKind | null;
}

/**
 * The rate limits, the watch, the route and the quiet, in one place. It decides; it sends nothing.
 * `ask` answers `sent` when a haptic should go out NOW (and counts it as gone), and `pump` hands back
 * a message that was held, once it may go. Made once; allocates nothing after.
 */
export class TickGovernor {
  /** The times of the last `ceiling` haptics, ms. */
  private readonly sent = new Float64Array(WB_TICKS.ceiling).fill(Number.NEGATIVE_INFINITY);
  private sentAt = 0;
  private lastAny = Number.NEGATIVE_INFINITY;
  private lastLong = Number.NEGATIVE_INFINITY;
  private readonly lastOf = new Float64Array(TICK_KINDS.length).fill(Number.NEGATIVE_INFINITY);
  private watch: WatchWord | null = null;
  private readonly word: WatchWord = { rateHz: 0, delayMs: 0, battery: null };
  private watchAt = Number.NEGATIVE_INFINITY;
  private wasWorkbench = false;
  private tookAt = Number.NEGATIVE_INFINITY;
  /** A message waiting for quiet to end: when it was asked for, or -Infinity for none. */
  private heldAt = Number.NEGATIVE_INFINITY;
  private readonly out: TickDecision = { verdict: 'not-a-tick', pattern: null, strengthOf: null };
  /** How many were sent, and how many were not, since it was made. */
  count = 0;
  dropped = 0;

  /** The newest frame's word on the watch (null: none is streaming), and when it was said, ms. */
  hear(watch: WatchWord | null, at: number): void {
    if (watch) { this.word.rateHz = watch.rateHz; this.word.delayMs = watch.delayMs; this.word.battery = watch.battery; this.watch = this.word; } else this.watch = null;
    this.watchAt = at;
  }

  /** Is a watch streaming, as far as is known at `at`? A word older than `watchFreshMs` says nothing about now. */
  streaming(at: number): boolean {
    return at - this.watchAt <= WB_TICKS.watchFreshMs && at >= this.watchAt && watchStreams(this.watch);
  }

  /** The route, as of `at`: the moment the Workbench takes the hands is remembered, and giving them back drops whatever waited. */
  private follow(workbench: boolean, at: number): void {
    if (workbench && !this.wasWorkbench) this.tookAt = at;
    if (!workbench) this.heldAt = Number.NEGATIVE_INFINITY;
    this.wasWorkbench = workbench;
  }

  private refuse(verdict: TickVerdict): TickDecision {
    this.dropped++;
    this.out.verdict = verdict; this.out.pattern = null; this.out.strengthOf = null;
    return this.out;
  }

  /** May a haptic of this kind go out at `at`? The answer is one object, reused: read it at once. */
  ask(kind: TickKind, at: number, facts: TickFacts): TickDecision {
    const rule = TICK_RULES[kind];
    if (!rule) return this.refuse('not-a-tick');
    this.follow(facts.workbench, at);
    if (!facts.workbench) return this.refuse('not-in-workbench');
    if (at - this.tookAt < WB_TICKS.handoverMs) return this.refuse('handover');
    if (!this.streaming(at)) return this.refuse('no-watch');
    if (kind === 'detent' && !detentsOn(this.watch)) return this.refuse('detents-off');
    const k = TICK_KINDS.indexOf(kind);
    if (at - this.lastOf[k]! < rule.gapMs) return this.refuse('too-soon');
    if (facts.quiet) {
      // A feel is his own action: late, it would be a lie. A message is news, and keeps for a moment.
      if (rule.class === 'message') { this.heldAt = at; this.out.verdict = 'held'; this.out.pattern = null; this.out.strengthOf = null; return this.out; }
      return this.refuse('quiet');
    }
    if (at - this.lastLong < WB_TICKS.afterLongMs) return this.refuse('after-long');
    if (at - this.lastAny < WB_TICKS.gapMs) return this.refuse('too-soon');
    // The ceiling: the oldest of the last `ceiling` must be more than a second ago.
    if (at - this.sent[this.sentAt]! < 1000) return this.refuse('ceiling');
    this.sent[this.sentAt] = at;
    this.sentAt = (this.sentAt + 1) % this.sent.length;
    this.lastAny = at;
    this.lastOf[k] = at;
    if (rule.pattern === 'long') this.lastLong = at;
    this.count++;
    this.out.verdict = 'sent'; this.out.pattern = rule.pattern; this.out.strengthOf = kind;
    return this.out;
  }

  /**
   * Called as time passes (main calls it with every frame): a message that was held for quiet goes
   * now if quiet has ended, and is forgotten if it waited too long or the Workbench gave the hands back.
   */
  pump(at: number, facts: TickFacts): TickDecision | null {
    this.follow(facts.workbench, at);
    const held = this.heldAt;
    if (held === Number.NEGATIVE_INFINITY) return null;
    if (at - held > WB_TICKS.waitHoldMs) { this.heldAt = Number.NEGATIVE_INFINITY; this.dropped++; return null; }
    if (facts.quiet) return null;
    this.heldAt = Number.NEGATIVE_INFINITY;
    const decision = this.ask('wait', at, facts);
    if (decision.verdict === 'sent') return decision;
    // A tick went out a moment ago: it waits a little longer, on its first deadline. Anything else (no watch, the hands given back): it is gone.
    if (decision.verdict === 'too-soon' || decision.verdict === 'ceiling' || decision.verdict === 'after-long') { this.heldAt = held; this.dropped--; }
    return null;
  }
}

/* ────────────────────────── a new wait ────────────────────────── */

/**
 * Which agents have BEGUN to wait since the last report: the count of them. `known` is the caller's
 * memory (session id to when its wait began), kept true here: an agent that stopped waiting is
 * forgotten, so its next wait is new. The FIRST report it is ever shown names nobody new: those
 * waits were there before anyone was listening, and the waiting mark already shows them.
 */
export function newWaits(known: Map<string, number>, report: AgentsReport, first: boolean): number {
  let fresh = 0;
  const now = new Set<string>();
  for (const orb of report.orbs) {
    if (orb.state !== 'waiting' || !orb.wait) continue;
    now.add(orb.id);
    const since = known.get(orb.id);
    if (since === undefined || since !== orb.wait.since) {
      known.set(orb.id, orb.wait.since);
      if (!first) fresh++;
    }
  }
  for (const id of known.keys()) if (!now.has(id)) known.delete(id);
  return fresh;
}
