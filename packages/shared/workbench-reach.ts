import type { WorkbenchHandsConfig } from './workbench-hands.js';

/**
 * A reach that fits how he sits (docs/14-WORKBENCH-IDEAS § 26 The reach survey; William, 2026-11-30:
 * "his elbow rests at his lap or hip").
 *
 * THE HAND THIS IS WRITTEN FOR does not float at chest height on a whole arm. The elbow is DOWN, on
 * the lap, the hip or a chair arm, and stays there; the forearm does the pointing. So the palm moves
 * on a piece of a sphere whose centre is the elbow and whose radius is about a forearm:
 *
 *     side to side   the forearm swings about the upright through the elbow        (free, and wide)
 *     up and down    the forearm tips about the elbow from where it rests           (free going down,
 *                                                                                    tiring going up)
 *     toward the screen: it cannot, without the elbow leaving its rest. Depth is not a control.
 *
 * WHAT THAT DECIDES, each as a number that can be read off `ReachProfile`:
 *
 *   1. THE TRAVEL IS SMALL, AND WIDER THAN IT IS TALL. A forearm of 0.33 m resting 35 degrees above
 *      level and swinging 38 degrees each way carries the palm 16.6 cm to either side; tipped 18
 *      degrees up it rises 7.4 cm, and 22 degrees down it falls 11.5 cm. That patch, and no more, is
 *      mapped onto the whole view: the canvas's edge is where the patch's edge is. (The phase-1
 *      mapping asked for 20 cm each way and 12 cm up and down from wherever the ray began.)
 *      THE PATCH WAS MADE LARGER ON 2026-11-30, when the reach became the app's own. Its first
 *      figures (28, 12 and 18 degrees: 12.7 cm, 5.2 cm, 9.3 cm) were written from a description of
 *      an arm. Replayed on recorded motion of a seated hand they followed the hand exactly as often
 *      as the phase-1 mapping does (the reach never decides WHETHER a hand is followed), but left
 *      its ray pressed against an edge of the view for about a tenth of the time it was followed,
 *      where phase 1 leaves it there a thirtieth; and the ray's wander was half as large again.
 *      With these figures the ray is at an edge about half to two thirds as often and wanders a
 *      quarter less, on the same frames (test/workbench-wave3-reach.test.ts holds the comparison
 *      on the tracked session and, where they are, on the local ones). The two rules of its shape
 *      are kept: wider than it is tall, and less up than down. Still a *start*: where the hand
 *      RESTS in its patch is learnt from the first offer of a sitting, which on recorded motion is
 *      often a hand still on its way up, and only a survey (`home`) settles that.
 *   2. THE REST IS NOT THE MIDDLE. Lowering a supported forearm costs nothing and raising it is the
 *      one thing here that tires, so the hand at rest sits ABOVE the middle of the view
 *      (`homeAt`, +0.22 with the defaults): the short way up reaches the top, the long way down
 *      reaches the bottom.
 *   3. NOTHING IS MEASURED FROM THE LENS'S AXIS OR FROM A BOX IN THE AIR. Where the patch is, is
 *      where his hand is when he first offers it (`home: null`: learnt, per visit), until a survey
 *      has measured it. A hand at the lap and a hand at the chest are mapped the same way; the only
 *      thing that depends on where the camera stands is whether it can see the hand at all, and that
 *      is a cone from the lens (`seen`, and the camera's own field), not a box round its axis.
 *   4. THE SAME TRAVEL TURNS THE GLOBE (`turn`), so a stroke that crosses the patch carries the wall
 *      across the view; the globe is turned in strokes, not by reaching.
 *
 * THE DATA SHAPE IS THE POINT. `ReachProfile` is plain numbers a later reach survey fills in
 * (`source: 'survey'`): the arc, the patch, the wander, the range. `DEFAULT_REACH` is the same shape
 * with nobody measured: adult anthropometry and docs/13's figures, every one a *start*. Nothing of
 * William's own hand is written here; his profile, when a survey makes one, lives in userData.
 *
 * NOT DONE, and why: a gain that rises with the hand's speed (the desktop pointer has one). It would
 * give finer aim on a small patch, and it would break the one thing the survey's patch and the
 * frame's marks rest on, that the same place in his reach is the same place on the wall. To be
 * looked at again when a survey has measured his throughput (`bitsPerS`).
 *
 * Pure, timerless, allocation only where a profile is read or made (never per sample).
 *
 * WHERE IT GOES (for whoever wires it; the app's controller still makes `new WorkbenchHands()`):
 *   src/renderer/hologram/workbench.ts:
 *     private readonly hands = new WorkbenchHands(reachHands(DEFAULT_REACH));
 *   and, when a survey has written one (userData/gesture-calibration.json, read by main and sent to
 *   the window), `reachHands(readReach(raw).profile)`: a profile that does not read is refused in
 *   words (`reason`) and the default stands.
 */

export const REACH_VERSION = 1;

export interface ReachProfile {
  v: typeof REACH_VERSION;
  /** `default`: nobody has measured it. `survey`: the reach survey filled it in. */
  source: 'default' | 'survey';
  /** When the survey ran, ms since epoch. Absent on the default. */
  at?: number;
  /** The arm that points. The watch is on his right wrist (docs/13). */
  side: 'right' | 'left';
  /** Elbow to the middle of the palm, metres: the radius of the arc the hand moves on. */
  forearmM: number;
  /** The forearm's elevation where it rests when the hand is offered, degrees above level, elbow down. */
  restDeg: number;
  /** The patch: how far the forearm swings about the resting elbow before the arm has to lift, degrees. `side` is each way. */
  swing: { side: number; up: number; down: number };
  /** The hand's wander at rest, millimetres (a fingertip's; docs/13 measured 1.5 to 3). */
  jitterMm: number;
  /**
   * Where the camera sees the hand well: nearest and farthest from the lens, metres (docs/13: every
   * frame at 0.42 to 0.63, flickering past 0.70), and how far from the lens's axis the palm's centre
   * may be with the whole hand still in the picture, degrees to either side, above and below.
   */
  seen: { near: number; far: number; sideDeg: number; upDeg: number; downDeg: number };
  /** Where the offered hand rests, when a survey measured it: the palm's centre, metres, DESK frame. Null: learnt from the first offer of a visit. */
  home: [number, number, number] | null;
  /** Hand travel while turning the globe, against pointing: above 1 the globe goes further for the same travel. */
  turn: number;
  /** What the survey measured of his pointing, bits a second (ISO 9241-9). Absent until measured; nothing reads it yet. */
  bitsPerS?: number;
}

/** Nobody measured: an adult forearm, docs/13's figures for the hand's wander and the camera's range. Every number a *start*. */
export const DEFAULT_REACH: ReachProfile = Object.freeze({
  v: REACH_VERSION,
  source: 'default' as const,
  side: 'right' as const,
  forearmM: 0.33,
  restDeg: 35,
  swing: Object.freeze({ side: 38, up: 18, down: 22 }),
  jitterMm: 2.5,
  // The cone is NOT read off the device: a wide colour camera's field less half a hand. The survey measures it.
  seen: Object.freeze({ near: 0.3, far: 0.75, sideDeg: 38, upDeg: 25, downDeg: 27 }),
  home: null,
  turn: 1
});

/** What a profile may hold: outside these it is not a forearm, or not this desk. */
export const REACH_LIMITS = Object.freeze({
  forearmM: [0.2, 0.5] as const,
  restDeg: [0, 75] as const,
  side: [8, 60] as const,
  up: [4, 40] as const,
  down: [4, 40] as const,
  jitterMm: [0.2, 12] as const,
  near: [0.15, 0.8] as const,
  far: [0.4, 1.5] as const,
  coneDeg: [8, 60] as const,
  homeM: 1.2,
  turn: [0.5, 3] as const
});

const RAD = Math.PI / 180;
const within = (v: unknown, range: readonly [number, number]): v is number => typeof v === 'number' && Number.isFinite(v) && v >= range[0] && v <= range[1];

/**
 * Where the palm is for a forearm swung `yawDeg` to the pointing side and tipped `pitchDeg` from
 * level, relative to the ELBOW, metres, in the viewer's own axes (x his right, y up, z toward him):
 * the arc itself. For tests, and for the survey that will fit a profile to it.
 */
export function reachPoint(profile: ReachProfile, yawDeg: number, pitchDeg: number): [number, number, number] {
  const L = profile.forearmM;
  const p = pitchDeg * RAD, y = yawDeg * RAD;
  return [L * Math.cos(p) * Math.sin(y), L * Math.sin(p), -L * Math.cos(p) * Math.cos(y)];
}

export interface ReachTravel {
  /** Metres the palm travels from rest to the patch's edge: to either side, up, and down. */
  side: number;
  up: number;
  down: number;
}

/** How far the palm goes from rest to each edge of the patch: the arc's own arithmetic. */
export function reachTravel(profile: ReachProfile): ReachTravel {
  const L = profile.forearmM;
  const rest = profile.restDeg * RAD;
  // Tipping below level is not asked for: the patch's floor is the forearm level.
  const low = Math.max(0, profile.restDeg - profile.swing.down) * RAD;
  const high = Math.min(89, profile.restDeg + profile.swing.up) * RAD;
  return {
    side: L * Math.cos(rest) * Math.sin(profile.swing.side * RAD),
    up: L * (Math.sin(high) - Math.sin(rest)),
    down: L * (Math.sin(rest) - Math.sin(low))
  };
}

export interface ReachMap {
  /** Metres of palm travel from the middle of the canvas to its edge: x, then y. */
  reach: [number, number];
  /** Where the hand at rest sits on the canvas, NDC: above the middle, by how much easier down is than up. */
  homeAt: [number, number];
  /** The same travel while turning the globe. */
  turnReach: [number, number];
  /** The ray's wander on a still hand before any has been measured, NDC (RMS): what the snap's band starts from. */
  jitter: number;
}

/**
 * A fingertip's wander against the ray's. The ray rides the palm's centre (the mean of five
 * landmarks) through the One Euro filter, which leaves about a fifth of a fingertip's wander
 * (docs/13 has fingertips at 1.5 to 3 mm; docs/14 has the ray at 2.3 px of 1080 on a reach of 12 cm,
 * which is half a millimetre). *Start*.
 */
export const REACH_RAY_SHARE = 0.2;

/** The patch laid onto the canvas: what `WorkbenchHands` needs of a profile. */
export function reachMap(profile: ReachProfile): ReachMap {
  const t = reachTravel(profile);
  const y = (t.up + t.down) / 2;
  const turn = profile.turn > 0 ? profile.turn : 1;
  return {
    reach: [t.side, y],
    homeAt: [0, (t.down - t.up) / (t.down + t.up)],
    turnReach: [t.side / turn, y / turn],
    jitter: ((profile.jitterMm / 1000) * REACH_RAY_SHARE) / y
  };
}

/**
 * The mapping's numbers for this profile: handed to `new WorkbenchHands(...)`. The ray starts at the
 * hand's place in ITS OWN patch (learnt at the first offer, or the survey's), the patch is the arc's,
 * and in the camera's frame the region a hand may be offered in is the camera's own cone and the
 * range it sees well (`seen`), wherever in it the hand is: low and close is as good as anywhere. The
 * landmark model is what truly decides whether a hand is seen (one it cannot see is not sent); the
 * cone keeps a hand at the very edge of the picture, whose points are half invented, from being
 * followed, and is what the frame warns him of before he leaves it.
 */
export function reachHands(profile: ReachProfile): Partial<WorkbenchHandsConfig> {
  const map = reachMap(profile);
  return {
    reach: map.reach,
    turnReach: map.turnReach,
    start: 'home',
    homeAt: map.homeAt,
    home: profile.home ? [profile.home[0], profile.home[1]] : null,
    view: { side: Math.tan(profile.seen.sideDeg * RAD), up: Math.tan(profile.seen.upDeg * RAD), down: Math.tan(profile.seen.downDeg * RAD), near: profile.seen.near, far: profile.seen.far },
    jitterStart: map.jitter
  };
}

export type ReachRead = { ok: true; profile: ReachProfile } | { ok: false; reason: string; profile: ReachProfile };

/**
 * A profile from a file or a channel: checked whole, or refused whole in words, and then the default
 * stands (`profile` is always usable). A survey's numbers decide where his hand works, so one that is
 * out of range is not half believed.
 */
export function readReach(raw: unknown): ReachRead {
  const no = (reason: string): ReachRead => ({ ok: false, reason, profile: DEFAULT_REACH });
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return no('THE REACH IS NOT AN OBJECT');
  const o = raw as Record<string, unknown>;
  if (o['v'] !== REACH_VERSION) return no(`THE REACH IS VERSION ${String(o['v'])}, THIS READS ${REACH_VERSION}`);
  if (o['source'] !== 'default' && o['source'] !== 'survey') return no('THE REACH DOES NOT SAY WHERE IT CAME FROM');
  if (o['side'] !== 'right' && o['side'] !== 'left') return no('THE REACH DOES NOT SAY WHICH ARM');
  const L = REACH_LIMITS;
  if (!within(o['forearmM'], L.forearmM)) return no(`THE FOREARM IS NOT ${L.forearmM[0]} TO ${L.forearmM[1]} M`);
  if (!within(o['restDeg'], L.restDeg)) return no(`THE REST ELEVATION IS NOT ${L.restDeg[0]} TO ${L.restDeg[1]} DEGREES`);
  const swing = o['swing'] as Record<string, unknown> | null;
  if (swing === null || typeof swing !== 'object') return no('THE REACH HAS NO PATCH');
  if (!within(swing['side'], L.side) || !within(swing['up'], L.up) || !within(swing['down'], L.down)) return no('THE PATCH IS OUT OF RANGE');
  if (!within(o['jitterMm'], L.jitterMm)) return no(`THE WANDER IS NOT ${L.jitterMm[0]} TO ${L.jitterMm[1]} MM`);
  const seen = o['seen'] as Record<string, unknown> | null;
  if (seen === null || typeof seen !== 'object' || !within(seen['near'], L.near) || !within(seen['far'], L.far) || !(seen['far'] - seen['near'] >= 0.1)) return no('THE RANGE THE HAND IS SEEN AT IS OUT OF RANGE');
  if (!within(seen['sideDeg'], L.coneDeg) || !within(seen['upDeg'], L.coneDeg) || !within(seen['downDeg'], L.coneDeg)) return no('THE CONE THE HAND IS SEEN IN IS OUT OF RANGE');
  const home = o['home'];
  if (home !== null && !(Array.isArray(home) && home.length === 3 && home.every((v) => within(v, [-L.homeM, L.homeM])))) return no('THE REST PLACE IS NOT THREE LENGTHS WITHIN REACH OF THE DESK');
  if (!within(o['turn'], L.turn)) return no(`THE TURN IS NOT ${L.turn[0]} TO ${L.turn[1]}`);
  if (o['at'] !== undefined && !(typeof o['at'] === 'number' && Number.isFinite(o['at']) && o['at'] > 0)) return no('THE SURVEY HAS NO TIME');
  if (o['bitsPerS'] !== undefined && !within(o['bitsPerS'], [0, 20])) return no('THE THROUGHPUT IS OUT OF RANGE');
  const profile: ReachProfile = {
    v: REACH_VERSION,
    source: o['source'],
    side: o['side'],
    forearmM: o['forearmM'],
    restDeg: o['restDeg'],
    swing: { side: swing['side'] as number, up: swing['up'] as number, down: swing['down'] as number },
    jitterMm: o['jitterMm'],
    seen: { near: seen['near'], far: seen['far'], sideDeg: seen['sideDeg'], upDeg: seen['upDeg'], downDeg: seen['downDeg'] },
    home: home === null ? null : [(home as number[])[0]!, (home as number[])[1]!, (home as number[])[2]!],
    turn: o['turn'],
    ...(o['at'] !== undefined ? { at: o['at'] as number } : {}),
    ...(o['bitsPerS'] !== undefined ? { bitsPerS: o['bitsPerS'] as number } : {})
  };
  // A patch too small to map: a hand that cannot move the ray across the view without the arm lifting.
  const travel = reachTravel(profile);
  if (!(travel.side >= 0.03 && travel.up + travel.down >= 0.03)) return no('THE PATCH IS TOO SMALL TO POINT WITH');
  return { ok: true, profile };
}
