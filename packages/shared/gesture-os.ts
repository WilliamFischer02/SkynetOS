/**
 * The OS control machine: metric hand frames in, Windows mouse commands out.
 *
 * ── The vocabulary, as William set it on 2026-11-30 (docs/13-GESTURE.md § The vocabulary) ───────
 *
 *   OPEN HAND, PALM TO THE SCREEN            the cursor, while the hand is inside the box. A clutch.
 *   INDEX AND MIDDLE TOGETHER TAP THE THUMB  a left click: down on contact, up on release.
 *   ...HELD, AND THE HAND MOVES              a drag, once the palm has left the slop.
 *   A FIST, HELD STILL                       one right click, after a dwell. Re-arms when the hand opens.
 *   INDEX AND MIDDLE TOGETHER, POINTING      presses nothing here (the Workbench drags with it); the cursor follows.
 *   TWO HANDS APART OR TOGETHER              zoom: Ctrl + wheel.
 *
 * The pose is named by hand-vocab.ts (`readHand`), the one classifier this machine and the Workbench
 * share. `vocabulary: 'v1'` in the config selects the vocabulary of 2026-11-20 instead (index to
 * thumb is the left button, a peace sign the right click); it is kept behind that flag and nowhere else.
 * NOT YET SEEN ON A REAL HAND: the new gestures. Everything about them here was built on the
 * synthetic hand and on recordings of the old vocabulary.
 *
 * gesture-control.ts is this file's elder sibling and stays: the 2026-09-12 machine for a webcam and
 * SkynetOS's own canvases. This one drives the real desktop, from the Gemini's metric frames, and
 * what it emits is injected into Windows. So its first job is not recognition. It is this:
 *
 * ── A BUTTON IS NEVER LEFT DOWN (docs/13 § Safety, S1) ───────────────────────────────────────────
 *
 * A missed click is an annoyance. A left button stuck down drags whatever is under the cursor for
 * as long as the mouse moves, and a stuck Ctrl turns every scroll into a zoom and every click into
 * a multi-select. The whole file is arranged around making that impossible to write by accident:
 *
 *   1. ONE place knows what is held (`held`), and ups are written in exactly three places: the
 *      release branch, when the fingers open; the tap that was judged late, whose down and up
 *      leave in one batch so nothing is held between them; and `leave`, for every way out the hand
 *      did not choose (loss, pause, stop, silence, the hand turning away, a handover, a zoom ending).
 *      `leave` writes the ups FIRST, before the phase changes and before any other command of that
 *      step, so no later line can fail between "decided to stop" and "let go". It only ever sends
 *      ups for what THIS machine pressed, or a `release`: never a bare up for a button it did not
 *      press, because Windows turns a stray right-button-up into a context menu (os-command.ts).
 *   2. Every reason to stop is checked at the TOP of the step, before a single hand is looked at:
 *      the switch, the emergency stop, a pause, a silent daemon, a clock that jumped, the injector
 *      disagreeing about what is held, a hand on the real mouse. The gesture logic runs only if all
 *      of them said go, and NOTHING is decided after it. That last clause was learned: the belief
 *      check once ran at the end of the step, put its `release` in front of a press made earlier
 *      in the same batch, and left the button down with the machine sure it was up. The fuzz in
 *      test/gesture-os-safety.test.ts found it on its 838th stream.
 *   3. FACTS CAN ONLY MAKE IT SAFER. `enabled: false`, `paused: true` and `emergencyStop: true`
 *      each latch a halt. Nothing that arrives as a fact un-halts it; only the two explicit inputs
 *      do, `resume` and `rearm`, and re-arming leaves it paused. It starts paused, every time (S2).
 *   4. Absence is treated as loss, with one named exception. Nothing heard from the daemon for
 *      200 ms: release, at once, and wait (below). The pointer hand gone from the frames: release.
 *      The exception is `presence: true` with no hands, which the depth camera says is a dropped
 *      MODEL frame, not a hand that left: coast, holding what is held and moving nothing, for at
 *      most `lostMs`. The same limit holds when no frame arrives at all but the daemon is still
 *      talking (messages the sanitiser refused): nothing is held past `lostMs` on its word alone.
 *   5. While anything is held a `heartbeat` goes out every step, so the injector's own dead-man
 *      (os-command.ts, 200 ms) can tell "main is alive and holding on purpose" from "main is gone".
 *   6. It checks its belief against the injector's report. If they disagree about what is held for
 *      longer than a report can be stale, it stops trusting both and releases.
 *
 * ── Silence releases, and does NOT latch (changed 2026-11-30) ────────────────────────────────────
 *
 * Until that day 200 ms of silence PAUSED the machine, and a pause needs a person. The first real
 * recording showed what that costs: one bad second (frames the sanitiser refused) switched hands
 * off for the rest of the session. Silence is now a reason the hand is not driving, like a hand on
 * the real mouse: everything is let go on the step it is noticed (S1, unchanged), every hand and
 * every gesture in progress is forgotten, and the indicator reads `present` / `daemon-silent`. When
 * the daemon is heard again nothing is resumed: the hand must come back by the ordinary route (in
 * the box, palm to the screen, nearly still for the dwell), and no button goes down until an OPEN
 * hand has been seen after that. Liveness is "a message arrived" (`frame`, or `alive: true` for one
 * the sanitiser refused), not "a valid hand arrived".
 *
 * ── A doubtful 3D sample does not blind it (changed 2026-11-30) ──────────────────────────────────
 *
 * `minHandConf` and `minTipConf` are guards against garbage, and they used to be absolute. In the
 * first recording the daemon's lift was failing its own bone check, so `conf` sat at 0.49 and the
 * fingertips at 0.20, and ten clean pinches pressed nothing. The rule now, exactly:
 *
 *   - A HAND is acted on when `conf >= minHandConf`, OR when `conf >= minHandConf2d` and its
 *     picture is clear (hand-vocab.ts `handPicture`: all 21 points in the frame, the hand big
 *     enough, the palm face-on). The daemon halves a hand's confidence when its LIFT fails, which
 *     is a statement about depth; the picture is what says whether there is a hand.
 *   - A PINCH DISTANCE is believed when hand-vocab.ts measured it from joints whose depth was
 *     measured, or in the clear picture; and otherwise only when the fingertips' `joint_conf` is at
 *     least `minTipConf`, as before. A distance that is not believed neither presses nor releases,
 *     and a button held on one that stays unbelieved for `lostMs` is let go.
 *
 * ── But a hand with no place in depth does not drive (added 2026-11-30) ──────────────────────────
 *
 * The rule above forgives a doubtful FINGER. It does not forgive a hand the daemon could not anchor
 * in depth at all (lift.py: no palm depth, or one its calibrated size contradicts), which arrives with
 * its confidence and every joint at 0.25. Its picture may be perfectly clear, and its palm is still a
 * guess from how big the hand looks; the palm is the pointer. Such a hand is SEEN (the indicator reads
 * `present`, never `asleep`) and is not acted on: it does not take the pointer, engage, move the
 * cursor, press, or lend itself to a zoom (`handAnchored`). The pointer hand losing its anchor is
 * coasted through like a dropped frame, cursor held, and let go of after `lostMs`.
 *
 * ── And a gesture never approves (S6) ────────────────────────────────────────────────────────────
 *
 * No button goes down while the cursor is over a SkynetOS confirmation window. The rectangles are
 * handed in as facts; a press that would land in one is swallowed and reported as a misfire. This
 * machine has no output that means "yes".
 *
 * ── The machine ──────────────────────────────────────────────────────────────────────────────────
 *
 *   ASLEEP → PRESENT → ENGAGED → (CLOSING → DOWN → DRAGGING) → ENGAGED
 *
 *   ASLEEP     nobody at the desk.
 *   PRESENT    hands seen, not engaged. The keyboard gate lives here (S10).
 *   ENGAGED    the cursor follows the palm (os-pointer.ts).
 *   CLOSING    aperture falling fast, or a contact waiting to be judged: the cursor is frozen and the rewind is armed.
 *   DOWN       the left button is held and the palm is inside the drag slop: the cursor stays put.
 *   DRAGGING   the button is held and the cursor follows.
 *
 * Two side branches leave ENGAGED and come back: ZOOMING (two hands, Ctrl held) and SCROLLING (the
 * thumb-to-middle grab, behind a flag that is off).
 *
 * ── Six decisions that matter more than the rest ─────────────────────────────────────────────────
 *
 *  1. THE LEFT BUTTON IS A REAL BUTTON. Down on contact, up on release. No timer decides whether a
 *     tap "was" a click or a drag: a short one is a click because down and up land on one pixel,
 *     and one that travels is a drag because the button is still down. Every Windows control
 *     already understands that, and it removes a whole class of latency.
 *
 *  2. PINCH IS A NUMBER WITH TWO THRESHOLDS. Aperture = thumb tip to the midpoint of the index and
 *     middle tips, over hand size (v1: to the index tip). It goes on below `pinchOn` and off above
 *     the higher `pinchOff`. One threshold chatters: noise across it would be a burst of clicks.
 *     The gap between the two is what a held drag survives on. Going ON also needs the SHAPE
 *     (hand-vocab.ts: the two fingers together, bent toward the thumb and not folded into the
 *     palm); coming off needs only the distance, so a shape that wavers never drops a drag.
 *
 *  3. A FIST AND A TAP ARE TOLD APART IN BOTH DIRECTIONS. The fist is now a command, and a hand
 *     closing into one carries the fingertips past the thumb (aperture 0.11 on the way through,
 *     measured on the synthetic hand). So:
 *       - a contact made while the ring and little finger are STILL is a tap, and presses at once;
 *       - a contact made while they are moving WAITS, cursor frozen, to see what the hand becomes:
 *         a fist (or the two fingers folding on into the palm) presses nothing; the fingers opening
 *         again was a tap, and its click is delivered whole, down and up, at the pixel the tap
 *         began on; the hand settling as a pinch is a press, late by the wait and no longer;
 *       - a fist disarms the left button, so OPENING one, which passes the same shape, is not a click;
 *       - any left press disarms the right click, and only an open hand seen `rightAfterLeftMs`
 *         after the release re-arms it: a hand that lets go of a tap by closing does not open a menu.
 *     A rate, not a posture, decides which contacts wait: a tap made with the other fingers already
 *     curled is still a tap.
 *
 *  4. THE CLICK LANDS WHERE THE FINGERS STARTED CLOSING. A hand drifts as it pinches. The rate of
 *     change of aperture is tracked as a signed progress value; when it falls fast the cursor
 *     freezes (CLOSING), and on contact the cursor is first moved back to where the ring says it
 *     was when the fall began (the rewind), then the button goes down.
 *
 *  5. THE CLUTCH. Engaged means: inside the interaction box, palm toward the screen, not over the
 *     keyboard, and held so, nearly still, for a moment. Anything else is a lifted mouse: a hand
 *     being carried back to where it is comfortable moves nothing. Leaving engagement lets go of
 *     the button, always. And no button goes down in an engagement until an OPEN hand has been
 *     seen in it: a hand that drifts into the box half closed, as hands at a desk do, presses nothing.
 *
 *  6. NOTHING HERE NEEDS TRAINING OR A CALIBRATION. Before a calibration exists the box and the
 *     thresholds are documented defaults (DEFAULT_OS_CONFIG). Every figure marked *start* is an
 *     opening value for tuning at the desk, not a measurement.
 *
 * Pure, owning no timers and never calling `Date.now()`: every decision is made from the `atMs` it
 * is given, so a ten-second hold, a 200 ms silence and a one-second yield are all tested in
 * milliseconds against the synthetic metric hand (hand-synth-metric.ts).
 *
 * What the caller owes it:
 *   - `step` once per frame AND on a timer when no frame has arrived (`frame: null`), every 50 ms
 *     or faster. Without the ticks a silent daemon cannot be noticed, because nothing calls.
 *   - `alive: true` on a step with no frame when the daemon has nevertheless said something since
 *     the last step (a message the sanitiser refused, a status). Then it is not silent.
 *   - `atMs` from one clock, `Date.now()` in main, the clock `InjectReport.physicalAt` is stamped
 *     on. (The yield survives the two disagreeing; it is simply exact when they agree.)
 *   - the commands of one step handed to the injector as one batch, in order.
 *   - a daemon that keeps sending frames, empty ones included, faster than five a second even when
 *     idle. 200 ms without a message is silence, and silence lets go (hand-frame.ts, DAEMON_SILENCE_MS).
 */

import { DAEMON_SILENCE_MS, type DaemonCalibration, type FrameHand, type FrameSpace, type HandFrame, type Vec3Tuple } from './hand-frame.js';
import { handGeometry } from './hand-geometry.js';
import { DEFAULT_HAND_VOCAB, handFeatures, handPicture, readingFrom, type DistanceTier, type HandFeatures, type HandPoseV2, type HandReading, type HandVocabConfig } from './hand-vocab.js';
import { WHEEL_NOTCH, type HeldState, type InjectReport, type OsCommand, type ReleaseReason, type VirtualDesktop } from './os-command.js';
import { DEFAULT_POINTER_CONFIG, createPointer, type PointerConfig, type Point } from './os-pointer.js';
import { ANATOMICAL_MODEL, POSE_CLASSES, argmax, classify, poseFeatures, type PoseClass, type Posterior } from './pose-model.js';

// ── configuration ────────────────────────────────────────────────────────────────────────────────

export type ZoomStart = 'palms' | 'pinch';

/**
 * Which gestures press. 'v2' is William's of 2026-11-30 (the two-finger tap, the held fist).
 * 'v1' is the one it replaced (index to thumb, the peace sign), kept behind this flag only.
 */
export type OsVocabulary = 'v2' | 'v1';

export interface OsControlConfig {
  /** The vocabulary. The default is 'v2'. */
  vocabulary: OsVocabulary;
  /**
   * The classifier's own thresholds (hand-vocab.ts). Its `pinchOn` and `pinchOff` are overridden by the two
   * below, so the shape test and the smoothed aperture can never disagree about where contact is.
   */
  vocab: HandVocabConfig;

  // the clutch
  /** Interaction box half-extents in the DESK frame when no calibration supplies one, metres. */
  defaultBox: Vec3Tuple;
  /** Before any calibration the daemon speaks the CAMERA frame: the box is this far in front of the lens, with these half-extents. */
  cameraBoxCentre: Vec3Tuple;
  cameraBox: Vec3Tuple;
  /** A hand already inside the box stays in until it is this far outside, metres. Stops chatter at the wall. */
  boxExitMarginM: number;
  /** Palm toward the screen: the angle between the palm normal and the screen, degrees, to engage and to stay engaged. */
  palmEnterDeg: number;
  palmExitDeg: number;
  /** The conditions must hold this long before the clutch closes: a hand passing through the box is not asking for the cursor. */
  engageDwellMs: number;
  /** ...with the palm slower than this, m/s. A hand being carried back to where it is comfortable is still lifted. */
  engageStillSpeed: number;
  /** S10: a hand whose lowest joint is within this of the desk plane, over the keyboard rectangle, is not engaged. */
  keyboardHeightM: number;
  /** ...and stays gated until it has risen this much further. */
  keyboardExitM: number;
  /** The keyboard rectangle is grown by this on every side: hands overhang the keys. */
  keyboardMarginM: number;

  // tracking
  /** A dropped model frame (`presence` true, hand missing) is coasted through for at most this. docs/13: 300. */
  lostMs: number;
  /** When depth says nothing is there either (`presence` false), the hand has LEFT: let go after this much shorter grace. */
  goneMs: number;
  /** A hand the model is less sure of than this is not acted on, unless its picture is clear (the next field). */
  minHandConf: number;
  /**
   * ...and a hand whose 2D picture is clear (hand-vocab.ts `handPicture`) is acted on down to this. Below it
   * nothing is: the floor against garbage. The daemon halves `conf` when its 3D lift fails, so half of
   * `minHandConf` is "the model was as sure as ever, the depth was not".
   */
  minHandConf2d: number;
  /**
   * The daemon's mark for a hand it could NOT ANCHOR IN DEPTH (gesture_daemon/perception/lift.py:
   * CONF_NO_ANCHOR, no palm depth at all, the distance guessed from the hand's apparent size; and
   * CONF_FRAME_FAIL, a palm depth the calibrated hand size contradicts). Such a hand arrives with its
   * confidence, and every joint's, at this figure or under it. It is seen and it does not drive: see
   * `handAnchored`. Not a tuning value: it changes only if the daemon's two constants do.
   */
  noAnchorConf: number;
  /**
   * Fingertip confidence below this: an aperture that rests on UNMEASURED depth is not believed. It neither
   * presses nor releases. An aperture hand-vocab.ts took from measured depth or from the clear picture is
   * believed whatever this says (the header: a doubtful 3D sample does not blind it).
   */
  minTipConf: number;
  /** A hand that vanishes and reappears under a NEW id this close to where it was is the same hand, metres. */
  adoptRadiusM: number;
  /** Another hand must have the better claim to the pointer for this long, continuously, before it takes it. */
  handoverMs: number;
  /** Which hand points when there is no watch, no incumbent, and otherwise nothing to choose between them. */
  preferredSide: 'left' | 'right';
  /** No hand and no presence for this long is ASLEEP. */
  asleepMs: number;

  // the pinch
  /** Aperture (thumb tip to index tip over hand size) below this is contact. */
  pinchOn: number;
  /** ...and above this, higher, is release. */
  pinchOff: number;
  /** Time constants of the smoothing on aperture and on its rate of change, ms. */
  apertureTauMs: number;
  rateTauMs: number;
  /** Aperture falling faster than this, per second, is a hand closing: freeze the cursor. */
  closingRate: number;
  /** ...and falling faster than this is where a closing is counted as having STARTED, for the rewind. */
  closingOnsetRate: number;
  /** A closing that has not reached contact after this long was not a pinch: the cursor is given back. */
  closingMaxMs: number;
  /** The rate is smoothed, so it notices a closing late by about this much. The rewind reaches this much further back. */
  rewindLeadMs: number;
  /**
   * The ring and little finger curling or uncurling faster than this, per second, is the WHOLE HAND changing
   * shape: a fist being made or opened, a sign being formed. The cursor freezes, and a thumb-to-index contact
   * made meanwhile is not a pinch.
   */
  gripRate: number;
  /** ...and faster than this is where a change of shape is counted as having STARTED, for the right click's rewind. */
  gripOnsetRate: number;
  /** Time constants of the smoothing on the grip and on its rate, ms. Slower than the aperture's: see the default. */
  gripTauMs: number;
  gripRateTauMs: number;
  /** Palm travel while the button is down, metres, before the cursor starts to follow. */
  dragSlopM: number;
  /** Smoothing on that travel, ms. It starts from zero at contact, so it carries nothing over from the closing. */
  dragTauMs: number;
  /** A second press this soon after the first, and this near it, is snapped onto the first: a double click. */
  doubleClickMs: number;
  doubleClickSnapPx: number;

  /**
   * v2. A contact made while the ring and little finger are moving faster than `gripOnsetRate` waits to be
   * judged (the header, decision 3), for at most this long.
   */
  pinchPendingMs: number;
  /**
   * v2. What decides it when the wait runs out with the fingers still moving: the index and middle having
   * curled this much further than they were at contact is a fist being made; less is a tap.
   */
  pendingFoldCurl: number;
  /** v2. And curled this much further at ANY moment of the wait, there is no need to wait longer: a fist. */
  pendingFoldCurlNow: number;
  /** v2. The wait ends early, as a press, once every finger has been still for this long. */
  pendingSettleMs: number;
  /** v2. A pose must be read for this long before the machine acts on it (a fist's dwell, an open hand's arming). */
  poseSettleMs: number;

  // the right click
  /** The fist (v1: the peace sign) must be held, palm nearly still, for this long. */
  rightDwellMs: number;
  /** "Nearly still", m/s. */
  rightStillSpeed: number;
  /** The hand must have been OPEN no longer ago than this when the sign settled. Otherwise it was passing through. */
  fromOpenMs: number;
  /**
   * v2. An open hand re-arms the right click only when it is seen at least this long after the left button
   * came up: a fist reached within a moment of letting go of a tap is the hand closing, not a command.
   */
  rightAfterLeftMs: number;
  /** Pose probabilities: smoothing time constant, and the hysteresis a pose is entered and left with. */
  poseTauMs: number;
  poseEnter: number;
  poseExit: number;

  // zoom
  /** How a zoom is deliberately started. Both are built; William chooses at the desk (docs/13, open question 2). */
  zoomStart: ZoomStart;
  /** 'palms': both hands open, palms facing each other within `zoomFacingDeg`, slower than `zoomStillSpeed`, for this long. */
  zoomStillMs: number;
  zoomStillSpeed: number;
  zoomFacingDeg: number;
  /** Once zooming, the palms may turn this far from facing before the zoom ends. */
  zoomFacingExitDeg: number;
  /** The separation must change by more than this before anything happens, metres. Tremor does nothing. */
  zoomDeadbandM: number;
  /** Metres of separation change, beyond the dead band, per wheel notch. */
  zoomNotchM: number;
  /** Smoothing on the separation, ms. */
  separationTauMs: number;

  // scroll grab
  /** Thumb to MIDDLE finger, hold and move, scrolls. OFF until William asks for it (docs/13, open question 3). */
  scrollGrab: boolean;
  /** Metres of palm travel per wheel notch while grabbing. */
  scrollNotchM: number;

  // safety
  /** S4: a movement of the real mouse yields the pointer for this long. */
  yieldMs: number;
  /** S6: a confirmation rectangle is grown by this many pixels before the test. Rounding must not let a press through at its edge. */
  confirmMarginPx: number;
  /** Belief and the injector's report may disagree about what is held for this long (a report can be stale), then everything is released. */
  heldMismatchMs: number;

  pointer: PointerConfig;
}

/**
 * Every value marked *start* is an opening value for tuning at the desk (docs/13: nothing here has
 * been measured on the Gemini). The reasons are beside each, because a threshold without one is a
 * threshold nobody dares change.
 */
export const DEFAULT_OS_CONFIG: OsControlConfig = {
  vocabulary: 'v2',
  vocab: DEFAULT_HAND_VOCAB,
  // *start*. A box an elbow-resting forearm sweeps: 60 cm wide, 40 high, 50 deep. Calibration step 4 replaces it.
  defaultBox: [0.3, 0.2, 0.25],
  // *start*. Uncalibrated, all that is known is the lens: a hand 0.3 to 0.9 m in front of it, near its axis.
  cameraBoxCentre: [0, 0, 0.6],
  cameraBox: [0.35, 0.25, 0.3],
  // Six times the 5 mm raw jitter target: a hand resting at the wall does not flap in and out.
  boxExitMarginM: 0.03,
  // *start*. 50 degrees to engage is a hand plainly offered to the screen; 70 to stay means a wrist that
  // rolls during a drag does not drop it, while a palm turned to face the other hand (90) always lets go.
  palmEnterDeg: 50,
  palmExitDeg: 70,
  // *start*. Six frames at 60 fps: longer than a hand takes to cross the box wall, shorter than anyone notices.
  engageDwellMs: 100,
  // *start*. Measured on the synthetic hand: without it, a hand brought back into the box at 1.6 m/s engaged
  // 100 ms after crossing the wall and threw the cursor 554 px with the rest of its travel. 0.15 m/s is a
  // hand arriving, not travelling; it is under the gain's midpoint, so nothing fast is ever the first movement.
  engageStillSpeed: 0.15,
  // docs/13 S10: "within 6 cm (start) of the desk plane over the keyboard rectangle".
  keyboardHeightM: 0.06,
  keyboardExitM: 0.02,
  keyboardMarginM: 0.03,

  // docs/13 § The machine, and the repo's own figure since 2026-09-11.
  lostMs: 300,
  // *start*. Three frames. Depth presence needs no model, so "no blob" is believed far sooner than "no landmarks".
  goneMs: 50,
  minHandConf: 0.5,
  // Half of it. Measured 2026-11-30: with the lift failing, a hand the model scored 0.98 arrived as 0.49.
  minHandConf2d: 0.25,
  // The daemon's own mark, not a tuning value: lift.py CONF_NO_ANCHOR and CONF_FRAME_FAIL are both 0.25.
  noAnchorConf: 0.25,
  minTipConf: 0.3,
  // *start*. Less than half the narrowest distance two hands are ever held apart, more than a hand moves in a lost frame.
  adoptRadiusM: 0.08,
  // *start*. Fifteen frames of a consistently better claim: a flag that flickers for a frame moves nothing.
  handoverMs: 250,
  preferredSide: 'right',
  asleepMs: 3000,

  // *start*. With a 0.19 m hand: contact below 2.8 cm between the two fingertip LANDMARKS (which sit inside
  // the fingers, 1 to 1.5 cm apart when the pads touch), release above 4.7 cm. The 1.9 cm between them is
  // nearly four times the 5 mm raw jitter target. Calibration step 5 fits both to William's pinch.
  pinchOn: 0.15,
  pinchOff: 0.25,
  // One frame of smoothing on the aperture (contact is at most a frame late), two and a half on its rate.
  apertureTauMs: 20,
  rateTauMs: 40,
  // *start*. A quick pinch covers 0.3 of aperture in 80 to 150 ms: 2 to 3.7 a second, and 1.5 catches those.
  // Measured on the synthetic hand held still and open for a minute: with 2 mm of joint noise the freeze
  // never tripped, with 5 mm it tripped on 4 frames of 3,600. A slower pinch is not frozen but is still rewound.
  closingRate: 1.5,
  closingOnsetRate: 0.6,
  closingMaxMs: 250,
  rewindLeadMs: 40,
  // *start*. Measured on the synthetic hand: closing into a FIST carries the index tip past the thumb tip, the
  // aperture dips to 0.11 on the way through, and without this gate every fist was a click (and opening it
  // another). A pinch leaves the ring and little finger where they were; a fist curls them by 0.8 of their
  // range. 1.5 a second catches any fist made or opened in under about half a second. It is a rate, not a
  // posture, on purpose: someone who pinches with the other fingers already curled is not refused.
  gripRate: 1.5,
  gripOnsetRate: 0.6,
  // *start*. Twice the aperture's smoothing: the grip is two whole fingers' curl, noisier than one distance,
  // and it has time, because a fist takes 50 ms to carry the fingertips to the thumb. With the aperture's own
  // 20 and 40 ms, 5 mm of joint noise was enough to refuse four honest clicks in a hundred (measured on the
  // synthetic hand, test/gesture-os-safety.test.ts).
  gripTauMs: 40,
  gripRateTauMs: 80,
  // *start*. A pinch barely moves the palm, so the slop can be small: 1 cm, five times the filtered jitter target.
  dragSlopM: 0.01,
  // *start*. Three and a half frames: passes 37% of palm jitter, and a deliberate drag is noticed 60 ms in.
  dragTauMs: 60,
  // The Windows default double-click time. The snap radius is what a hand drifts between two quick pinches.
  doubleClickMs: 500,
  doubleClickSnapPx: 48,

  // *start*. The longest a quick fist takes to go from the shape of a tap to folded, with room: fifteen frames.
  pinchPendingMs: 250,
  // *start*. Measured on the synthetic hand: a tap's two fingers curl 0.08 further between the contact
  // threshold and the pads meeting, and stop; a fist made in 1.2 s has gone 0.21 further by the end of the
  // wait and a quicker one more. 0.13 is between the two, with 5 mm of joint noise either side.
  pendingFoldCurl: 0.13,
  pendingFoldCurlNow: 0.22,
  // *start*. Three frames: one frame in which a rate happens to read low is not a hand that has stopped.
  pendingSettleMs: 50,
  // *start*. Three frames: one misread frame names nothing.
  poseSettleMs: 50,

  // William, 2026-11-30: "a fist, held still for a dwell", start 450 ms. (The peace sign's was 250: V1_OS_CONFIG.)
  rightDwellMs: 450,
  rightStillSpeed: 0.08,
  // *start*. A fist takes 150 to 400 ms to make and 50 to settle; twice that, so a slow one still counts as
  // made from an open hand, while a hand that has rested closed for a second does not. (The peace sign's was 400.)
  fromOpenMs: 800,
  // *start*. Fifteen frames: longer than a release takes to turn into a closing hand.
  rightAfterLeftMs: 250,
  // As gesture-control.ts: the same model, the same smoothing, the same hysteresis.
  poseTauMs: 60,
  poseEnter: 0.6,
  poseExit: 0.35,

  // 'palms' is the variant closest to William's words. 'pinch' is the one with fewer misfires. He chooses.
  zoomStart: 'palms',
  // docs/13 and the brief: "held still for 150 ms (start), then move".
  zoomStillMs: 150,
  zoomStillSpeed: 0.1,
  zoomFacingDeg: 50,
  zoomFacingExitDeg: 70,
  // The brief: "a dead band at the start (start: 3 cm) so small tremor does nothing".
  zoomDeadbandM: 0.03,
  // *start*. 4 cm a notch: spreading the hands 30 cm past the dead band is about seven notches.
  zoomNotchM: 0.04,
  separationTauMs: 50,

  scrollGrab: false,
  // *start*. 2 cm a notch: a 10 cm stroke is five notches, about fifteen lines.
  scrollNotchM: 0.02,

  // docs/13 S4: "yields the pointer for one second".
  yieldMs: 1000,
  confirmMarginPx: 8,
  // The injector reports after every batch and at least ten times a second, so a report is at most 100 ms stale.
  heldMismatchMs: 250,

  pointer: DEFAULT_POINTER_CONFIG
};

/**
 * The vocabulary of 2026-11-20, with the two timings it was tuned with: index to thumb is the left
 * button, a peace sign held 250 ms the right click. Not the default, and not offered by any setting yet.
 */
export const V1_OS_CONFIG: OsControlConfig = { ...DEFAULT_OS_CONFIG, vocabulary: 'v1', rightDwellMs: 250, fromOpenMs: 400 };

/** A clock that runs backwards by more than this is not jitter between two timers, it is a different clock. */
export const CLOCK_STEP_MS = 1000;

/** A fall that eased no longer ago than this still counts as the fall that led to this contact. */
const FALL_MEMORY_MS = 60;

/** Capture stamps further apart than this are not consecutive frames: fall back to the caller's clock. */
const SIGNAL_STEP_MAX_MS = 1000;

// ── inputs and outputs ───────────────────────────────────────────────────────────────────────────

/** A rectangle in virtual-desktop pixels. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * What the rest of SkynetOS knows that the hands do not. Each of the three booleans can only make
 * the machine SAFER: any of them halts it, and none of them going back to "fine" starts it again.
 */
export interface OsFacts {
  /** The one switch, `gesture.os.enabled` (S5). */
  enabled: boolean;
  /** Paused by the user: a voice phrase, the tray, the indicator. */
  paused: boolean;
  /** The emergency-stop hotkey is, or has just been, pressed (S3). Latches inside the machine. */
  emergencyStop: boolean;
  /** Where SkynetOS confirmation windows are on screen right now (S6). */
  confirmRects: readonly PixelRect[];
  /**
   * A NATIVE confirmation box is open (S6): one Windows drew, whose rectangle nobody here can read.
   * While this is true nothing is pressed or moved ANYWHERE, and whatever was held is let go first;
   * the indicator reads `present` / `confirmation-open`. It is a veto, not a latch: when the box has
   * closed the hand may point again, but a pinch that was held through it is not a press (a press
   * needs an open hand seen first). Absent is false: added 2026-11-29, after the machine's own tests.
   */
  nativeQuestion?: boolean;
  /**
   * Where the SkynetOS windows are that can show an AGENT's prompt or an embedded claude.ai page
   * (a chat window, a face window): virtual-desktop pixels, like `confirmRects` (S6). No button
   * goes down on one, left or right; the cursor may still pass over it, and the indicator then
   * reads `engaged` / `agent-surface`. Absent is none.
   */
  agentRects?: readonly PixelRect[];
  /** The calibration, or null before the wizard has run. */
  calibration: DaemonCalibration | null;
}

export interface OsStepInput {
  /** Now, milliseconds, on the clock `InjectReport.physicalAt` is on. */
  atMs: number;
  /** The frame that just arrived, sanitised by hand-frame-parse.ts, or null when this is a timer tick with no frame. */
  frame: HandFrame | null;
  /**
   * The daemon said SOMETHING since the last step, though this step has no frame: a message the sanitiser
   * refused, a status, anything. Liveness is "a message arrived", so this alone keeps the machine from
   * reading silence. It keeps nothing held: with no frame the pointer hand is unseen, and after `lostMs`
   * of that everything is let go. Absent is false. Added 2026-11-30.
   */
  alive?: boolean;
  /** The injector's latest report, or null when it has not reported. Without one nothing is driven. */
  report: InjectReport | null;
  facts: OsFacts;
  /** An explicit request to start: "gesture mode". Honoured only when nothing is halting. */
  resume?: boolean;
  /** The explicit re-arm after an emergency stop: a hand on the keyboard or the real mouse, never a gesture (S3). Leaves it paused. */
  rearm?: boolean;
}

export type OsPhase = 'asleep' | 'present' | 'engaged' | 'closing' | 'down' | 'dragging' | 'zooming' | 'scrolling';

/** What the on-screen indicator shows (docs/13 § Voice, and the rest of the program). */
export type IndicatorState = 'asleep' | 'present' | 'engaged' | 'down' | 'dragging' | 'blocked' | 'paused' | 'stopped';

export type IndicatorReason =
  // paused. ('daemon-silent' is listed here for the words written when it WAS a pause; since 2026-11-30 the
  // machine only ever gives it with state `present`: silence lets go and waits, it does not latch.)
  | 'startup' | 'user' | 'disabled' | 'daemon-silent' | 'rearmed' | 'clock'
  // stopped
  | 'emergency-stop'
  // blocked
  | 'elevated-window'
  // present: why the hand that is seen is not driving
  | 'no-injector' | 'physical-mouse' | 'display-changed' | 'keyboard' | 'outside-box' | 'palm-away' | 'settling' | 'coasting' | 'no-hand'
  // present: a native confirmation box is open somewhere, so nothing is pressed anywhere (S6)
  | 'confirmation-open'
  // paused: a SENTENCE asked to arm, and the service is waiting for one hand held up to the screen
  | 'show-hand'
  // engaged: the cursor is over a SkynetOS window that can show a prompt from an agent, where nothing is pressed (S6)
  | 'agent-surface'
  // engaged: what it is in the middle of
  | 'closing' | 'zoom' | 'scroll';

export interface OsIndicator {
  state: IndicatorState;
  reason: IndicatorReason | null;
}

export type MisfireReason =
  /** S6: the press would have landed on a confirmation window. */
  | 'confirmation-window'
  /** S7: the foreground window is elevated and would have ignored it. */
  | 'blocked-window'
  /** A peace sign that was not reached from an open hand: passed through, not made. (v1.) */
  | 'peace-in-passing'
  /** A fist that was not reached from an open hand: a hand that came in closed, or has rested closed. (v2.) */
  | 'fist-in-passing'
  /** The fingers met the thumb because the whole hand was closing or opening (a fist), not because they came to it. */
  | 'whole-hand';

/** Discrete things that happened this step, for haptics and the indicator. */
export type OsEvent =
  /** The left button went down. `count` 2 is the second press of a double click, snapped onto the first. */
  | { type: 'press'; x: number; y: number; count: 1 | 2 }
  /** The left button came up without a drag. */
  | { type: 'click'; x: number; y: number }
  | { type: 'doubleClick'; x: number; y: number }
  | { type: 'dragStart'; x: number; y: number }
  /** `aborted`: the button was let go by the machine (loss, pause, the hand leaving), not by the fingers opening. */
  | { type: 'dragEnd'; x: number; y: number; aborted: boolean }
  | { type: 'rightClick'; x: number; y: number }
  | { type: 'zoomStart' }
  | { type: 'zoomStep'; direction: 'in' | 'out'; notches: number }
  | { type: 'zoomEnd' }
  | { type: 'scrollStart' }
  | { type: 'scrollEnd' }
  | { type: 'misfireSuppressed'; gesture: 'left' | 'right'; reason: MisfireReason };

/** The live progress values: each gesture as a number that moves, and its rate. */
export interface OsProgress {
  /**
   * The pinch aperture over hand size, smoothed, for the pointer hand: thumb tip to the midpoint of the index
   * and middle tips (v1: to the index tip). Null when there is no pointer hand or the distance is not believed.
   */
  aperture: number | null;
  /** Its rate of change per second. Negative is closing. */
  apertureRate: number | null;
  /** Distance between the two palm centres, metres, when two hands are seen. */
  separation: number | null;
  /**
   * How far through the right-click dwell the hand is, above 0 and up to 1: the fist (v1: the peace
   * sign) held still, as a share of `rightDwellMs`. ABSENT when the hand is not dwelling, which is 0 (added
   * 2026-11-29 for the indicator's ring; absent rather than 0 so every progress written before it
   * existed is still a whole one). It is gone again on the step the click fires.
   */
  dwell?: number;
}

export interface OsStepOutput {
  /** What to hand the injector, in order. On any step that lets go, the release is first. */
  commands: OsCommand[];
  indicator: OsIndicator;
  events: OsEvent[];
  progress: OsProgress;
  phase: OsPhase;
  /** What this machine believes is held. `right` is never held across a step: a right click is down and up in one batch. */
  held: HeldState;
  /** The last cursor position commanded, or null while the clutch is open. */
  cursor: Point | null;
  /** The id of the hand that has the pointer, or null. */
  pointerHand: number | null;
  /**
   * The pose the pointer hand is settled in, as hand-vocab.ts names it; null when there is no pointer hand
   * or it could not be read. `point2` presses nothing on the desktop and is reported here for whoever wants
   * it. Always written by this machine; optional only so an output built before 2026-11-30 is still a whole one.
   */
  pose?: HandPoseV2 | null;
}

export interface OsControl {
  step(input: OsStepInput): OsStepOutput;
}

// ── measurement: pure functions of one hand ──────────────────────────────────────────────────────

const THUMB_TIP = 4;
const INDEX_TIP = 8;
const MIDDLE_TIP = 12;

const distance3 = (a: Vec3Tuple, b: Vec3Tuple): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const cosDeg = (degrees: number): number => Math.cos((degrees * Math.PI) / 180);
const emaAlpha = (dtMs: number, tauMs: number): number => (tauMs <= 0 ? 1 : 1 - Math.exp(-Math.max(0, dtMs) / tauMs));

/**
 * Pinch aperture: fingertip to thumb tip, over the hand's own size, so it reads the same for any
 * hand at any distance. About 0.36 for a relaxed open hand, 0.07 with the pads touching.
 */
export function apertureOf(hand: FrameHand, finger: 'index' | 'middle' = 'index'): number {
  const tip = hand.joints[finger === 'index' ? INDEX_TIP : MIDDLE_TIP];
  const thumb = hand.joints[THUMB_TIP];
  if (!tip || !thumb || !(hand.size_m > 0)) return Number.NaN;
  return distance3(thumb, tip) / hand.size_m;
}

/**
 * The pose model, on metric joints. hand-geometry.ts takes "image landmarks" and squares them with
 * an aspect ratio; given the metric joints as they are and an aspect of 1 it measures the hand in
 * true 3D (its 'image' source with nothing to correct). Every feature the pose model uses is a
 * ratio of lengths within the hand, so the desk frame and the camera frame give the same answer.
 */
export function handShape(hand: FrameHand): { posterior: Posterior; grip: number } | null {
  const geometry = handGeometry({ landmarks: hand.joints.map(([x, y, z]) => ({ x, y, z })), aspect: 1 });
  if (!geometry) return null;
  // Grip: how curled the ring and little finger are, 0 to 1. The two fingers a pinch does not use.
  return { posterior: classify(poseFeatures(geometry), ANATOMICAL_MODEL), grip: (geometry.curl[3] + geometry.curl[4]) / 2 };
}

export const posePosterior = (hand: FrameHand): Posterior | null => handShape(hand)?.posterior ?? null;

/** The box a palm must be inside, for the frame the daemon is speaking and whatever calibration exists. */
function boxFor(space: FrameSpace, calibration: DaemonCalibration | null, config: OsControlConfig): { centre: Vec3Tuple; half: Vec3Tuple } {
  if (space === 'camera') return { centre: config.cameraBoxCentre, half: config.cameraBox };
  const box = calibration?.box;
  if (box && box.length === 3 && box.every((v) => Number.isFinite(v) && v > 0)) return { centre: [0, 0, 0], half: box };
  return { centre: [0, 0, 0], half: config.defaultBox };
}

function insideBox(palm: Vec3Tuple, box: { centre: Vec3Tuple; half: Vec3Tuple }, margin: number): boolean {
  for (let k = 0; k < 3; k++) {
    if (Math.abs(palm[k]! - box.centre[k]!) > box.half[k]! + margin) return false;
  }
  return true;
}

/**
 * S10, typing never clicks. True when the hand is low over the keyboard rectangle. Needs the desk
 * frame and a calibration that found the keyboard; without them there is no gate, and docs/13 says so.
 */
export function overKeyboard(hand: FrameHand, space: FrameSpace, calibration: DaemonCalibration | null, config: OsControlConfig, wasOver: boolean): boolean {
  const keyboard = calibration?.keyboard;
  if (space !== 'desk' || !calibration || !keyboard || !Number.isFinite(calibration.desk_y)) return false;
  const x0 = Math.min(keyboard.x0, keyboard.x1) - config.keyboardMarginM;
  const x1 = Math.max(keyboard.x0, keyboard.x1) + config.keyboardMarginM;
  const z0 = Math.min(keyboard.z0, keyboard.z1) - config.keyboardMarginM;
  const z1 = Math.max(keyboard.z0, keyboard.z1) + config.keyboardMarginM;
  if (![x0, x1, z0, z1].every(Number.isFinite)) return false;
  if (hand.palm[0] < x0 || hand.palm[0] > x1 || hand.palm[2] < z0 || hand.palm[2] > z1) return false;
  // The LOWEST joint: typing fingers are on the keys while the palm hovers above them.
  let lowest = hand.palm[1];
  for (const joint of hand.joints) lowest = Math.min(lowest, joint[1]);
  return lowest - calibration.desk_y < config.keyboardHeightM + (wasOver ? config.keyboardExitM : 0);
}

/**
 * When did this START? A run (the aperture falling, the hand changing shape) is remembered as when it began
 * and when it stopped. One that hesitates for less than FALL_MEMORY_MS is the same run and keeps its beginning;
 * one that stopped longer ago than that is forgotten.
 */
function noteRun(since: number | null, until: number | null, active: boolean, atMs: number): [number | null, number | null] {
  if (active) return [since === null || (until !== null && atMs - until > FALL_MEMORY_MS) ? atMs : since, null];
  if (since !== null && until === null) return [since, atMs];
  if (until !== null && atMs - until > FALL_MEMORY_MS) return [null, null];
  return [since, until];
}

/** Is the run still going, or only just over? Then its beginning is worth rewinding to. */
const runFresh = (since: number | null, until: number | null, atMs: number): since is number =>
  since !== null && (until === null || atMs - until <= FALL_MEMORY_MS);

const inRect = (p: Point, rect: PixelRect, margin: number): boolean =>
  p.x >= rect.x - margin && p.x <= rect.x + rect.width + margin && p.y >= rect.y - margin && p.y <= rect.y + rect.height + margin;

/** One string per desktop layout, so "did the displays change" is a comparison. */
const desktopKey = (desktop: VirtualDesktop): string =>
  `${desktop.x},${desktop.y},${desktop.width},${desktop.height}|${desktop.displays.map((d) => `${d.x},${d.y},${d.width},${d.height}`).join(';')}`;

// ── what is remembered about one hand between frames ─────────────────────────────────────────────

interface Track {
  id: number;
  /** When it was last seen: on the caller's clock, on the signal clock, and in which frame. */
  seenAt: number;
  sig: number;
  seenFrame: number;
  /** The frame this id first appeared in. A hand may only be ADOPTED as a lost one in the frame it is born. */
  bornFrame: number;
  hand: FrameHand;
  /**
   * The smoothed pinch aperture: thumb to the midpoint of index and middle (v2), or thumb to index (v1).
   * `middle` is thumb to the middle tip alone and `index` thumb to the index tip alone (the scroll grab's two).
   */
  aperture: number | null;
  middle: number | null;
  index: number | null;
  /** How `aperture` was obtained last frame (hand-vocab.ts). A change of source re-seeds it: no rate across the seam. */
  tier: DistanceTier | null;
  /** Rate of change of `aperture`, per second, smoothed. */
  rate: number;
  pinched: boolean;
  middlePinched: boolean;
  /** When the aperture began falling, and when it stopped (null while still falling). */
  fallSince: number | null;
  fallUntil: number | null;
  /** Curl of the ring and little finger, smoothed; its rate per second; and when the hand last began changing shape. */
  grip: number | null;
  gripRate: number;
  /** How curled the index and middle finger are (their mean), smoothed like the grip, and its rate per second. Null before the first reading. */
  two: number | null;
  twoRate: number;
  reshapeSince: number | null;
  reshapeUntil: number | null;
  tipsOk: boolean;
  tipsBadSince: number | null;
  /** v1: the webcam engine's pose model. */
  posterior: Posterior | null;
  pose: PoseClass | null;
  /** hand-vocab.ts on this frame (hysteresis from the frame before), and the features it read. */
  reading: HandReading | null;
  features: HandFeatures | null;
  /** v2: the pose the hand is SETTLED in (read for `poseSettleMs`), and the one waiting to replace it. */
  pose2: HandPoseV2 | null;
  pose2Next: { pose: HandPoseV2; since: number } | null;
  /** The last moment the settled pose was 'open'. */
  openAt: number | null;
  /** The palm, smoothed, and its speed in m/s. For stillness, not for the pointer. */
  smooth: Vec3Tuple;
  speed: number;
  inBox: boolean;
  onKeys: boolean;
  facing: boolean;
}

/** What latches. Silence is not here: it lets go and waits, and needs nobody to end it (the header). */
type HaltCause = 'emergency-stop' | 'disabled' | 'user' | 'startup' | 'rearmed' | 'clock';

const RELEASE_FOR: Record<HaltCause, ReleaseReason> = {
  'emergency-stop': 'emergency-stop',
  disabled: 'disabled',
  user: 'paused',
  startup: 'paused',
  rearmed: 'paused',
  clock: 'paused'
};

/**
 * Did the daemon place this hand in depth?
 *
 * A hand it could not anchor (no palm depth at all, or a palm depth its calibrated size contradicts) is
 * sent with `conf` at `noAnchorConf` and EVERY joint's `joint_conf` at it or under it (under: the joints of
 * a hand whose size has not settled are scaled down a little more, and a bone that failed is lower still).
 * Either sign is enough: the hand's own confidence at the mark, or not one joint above it. A hand that was
 * anchored always has a joint above it, because a failed bone lowers only the joints at its own far end.
 *
 * What it decides: whether the hand may DRIVE. An unanchored hand's `palm` is a guess along a line from the
 * lens, and the palm is the pointer; so the machine sees such a hand and acts on nothing it does.
 */
export function handAnchored(hand: FrameHand, noAnchorConf: number = DEFAULT_OS_CONFIG.noAnchorConf): boolean {
  if (!(hand.conf > noAnchorConf)) return false;
  for (let i = 0; i < hand.joint_conf.length; i++) if (hand.joint_conf[i]! > noAnchorConf) return true;
  return false;
}

// ── the machine ──────────────────────────────────────────────────────────────────────────────────

export function createOsControl(config: OsControlConfig = DEFAULT_OS_CONFIG): OsControl {
  const pointer = createPointer(config.pointer);
  const v2 = config.vocabulary !== 'v1';
  /** The classifier's thresholds, with contact where THIS machine's two thresholds put it. */
  const vocab: HandVocabConfig = { ...config.vocab, pinchOn: config.pinchOn, pinchOff: config.pinchOff };

  // ── the latches. It starts paused, every time (S2). ───────────────────────────────────────────
  let paused = true;
  let pauseCause: Exclude<HaltCause, 'emergency-stop' | 'disabled'> = 'startup';
  let stopped = false;
  /** The cause a release has already been sent for. `undefined` before the first step. */
  let haltCause: HaltCause | null | undefined;

  // ── the clocks ────────────────────────────────────────────────────────────────────────────────
  let lastAt: number | null = null;
  let lastFrameAt: number | null = null;
  /** When the daemon was last HEARD: a frame, or `alive`. Silence is counted from here. */
  let lastHeardAt: number | null = null;
  /** Nothing heard for DAEMON_SILENCE_MS. Not a latch: the next message ends it. */
  let silent = false;
  /** The signal clock: capture time made monotonic. Filters and rates run on it, so socket jitter is not speed. */
  let sig = 0;
  let frameNo = 0;
  let lastCaptureMs: number | null = null;
  let lastSpace: FrameSpace | null = null;

  // ── THE ONE PLACE THAT KNOWS WHAT IS HELD ─────────────────────────────────────────────────────
  const held = { left: false, ctrl: false };

  let phase: OsPhase = 'asleep';
  let reason: IndicatorReason | null = 'no-hand';
  const tracks = new Map<number, Track>();

  // ── the pointer hand ──────────────────────────────────────────────────────────────────────────
  let pointerId: number | null = null;
  let pointerSeenAt = 0;
  let pointerPalm: Vec3Tuple | null = null;
  let challenger: { id: number; since: number } | null = null;
  let eligibleSince: number | null = null;
  /** A press needs an OPEN-then-pinch seen while engaged. False after a press, a swallowed press, or arriving already pinched. */
  let armed = false;
  let middleArmed = false;
  /**
   * v2: an OPEN hand has been seen in this engagement. Nothing arms before it, so a hand that came into the
   * box half closed, or came back after a silence still pinching, presses nothing until it has opened.
   */
  let openSeen = false;
  /**
   * v2: a contact made while the other fingers were moving, waiting to be judged a tap or the start of a fist
   * (the header, decision 3). `curl` is how curled the two fingers were at contact, as read on that frame.
   */
  let pending: { since: number; target: Point; curl: number; stillSince: number | null } | null = null;
  let closingSince: number | null = null;
  let lastSeenAnything: number | null = null;

  // ── the click ─────────────────────────────────────────────────────────────────────────────────
  /** The press in progress: where it landed, the raw palm at contact, and the palm's smoothed travel since (the drag slop). */
  let down: { at: number; x: number; y: number; palmX: number; palmY: number; dx: number; dy: number; sig: number; count: 1 | 2 } | null = null;
  let lastClick: { downAt: number; x: number; y: number } | null = null;
  /** When the left button last came up, by the fingers or by the machine. The right click waits on it (v2). */
  let lastLeftUpAt: number | null = null;

  // ── the right click ───────────────────────────────────────────────────────────────────────────
  // v1 starts armed, as it always did. v2 starts DISARMED: only an open hand arms it.
  let rightArmed = !v2;
  /** The sign being held for a right click: the fist (v2) or the peace sign (v1). */
  let peace: { since: number; stillSince: number | null; fromOpen: boolean; aim: Point | null } | null = null;

  // ── zoom and scroll ───────────────────────────────────────────────────────────────────────────
  let zoom: { helperId: number; helperSeenAt: number; base: number; sent: number } | null = null;
  let zoomStillSince: number | null = null;
  let separation: { value: number; sig: number } | null = null;
  let scroll: { x: number; y: number } | null = null;

  // ── the injector ──────────────────────────────────────────────────────────────────────────────
  let lastDesktopKey: string | null = null;
  let yielding = false;
  /** The newest `physicalAt` seen so far, and the moment the pointer is yielded until. */
  let lastPhysicalAt: number | null = null;
  let yieldUntil: number | null = null;
  let wasBlocked = false;
  /** S6: a native confirmation box was open at the last step. */
  let questioning = false;
  let mismatchSince: number | null = null;

  /** The settled pose, in whichever vocabulary's terms: is this hand open, is it a fist. */
  const isOpen = (track: Track): boolean => (v2 ? track.pose2 === 'open' : track.pose === 'open');
  /** v2 counts a fist from the frame it is first read, not only once settled: it must DISARM at once. */
  const isFist = (track: Track): boolean => (v2 ? track.pose2 === 'fist' || track.reading?.pose === 'fist' : track.pose === 'fist');
  const poseOf = (track: Track | undefined): HandPoseV2 | null => track?.pose2 ?? null;

  const forgetGesture = (): void => {
    down = null;
    closingSince = null;
    peace = null;
    zoom = null;
    zoomStillSince = null;
    scroll = null;
    eligibleSince = null;
    armed = false;
    middleArmed = false;
    openSeen = false;
    pending = null;
    // v2: whatever ended the gesture, the next right click needs an open hand seen first.
    if (v2) rightArmed = false;
  };

  const forgetHands = (): void => {
    tracks.clear();
    pointerId = null;
    pointerPalm = null;
    challenger = null;
    separation = null;
    pointer.reset();
  };

  function step(input: OsStepInput): OsStepOutput {
    const commands: OsCommand[] = [];
    const events: OsEvent[] = [];
    const { facts, report } = input;
    const frame = input.frame;
    let progress: OsProgress = { aperture: null, apertureRate: null, separation: null };

    // ════ 0. THE CLOCK ══════════════════════════════════════════════════════════════════════════
    let atMs = input.atMs;
    let clockFault = false;
    if (!Number.isFinite(atMs)) {
      // A time that is not a number: stand still on the last good one, and halt (below).
      atMs = lastAt ?? 0;
      clockFault = true;
    } else if (lastAt !== null && atMs < lastAt) {
      // A tick stamped a hair before the frame that preceded it is two timers, not time travel.
      if (lastAt - atMs > CLOCK_STEP_MS) clockFault = true;
      else atMs = lastAt;
    }

    /**
     * LET GO. The only way out of DOWN, DRAGGING, ZOOMING or SCROLLING, and the only writer of ups.
     *
     * `how` is 'ups' when the hand itself ended it (it left the box, turned away, changed): the matching
     * ups are sent, and only for what this machine itself pressed: never a bare up, because Windows turns a
     * stray right-button-up into a context menu (os-command.ts). Otherwise it is the reason for a `release`,
     * which the injector turns into ups for everything IT pressed and has not released; `always` sends it
     * even when this machine believes nothing is held, for the edges docs/13 S1 lists by name. It is cheap,
     * and it is the one command that is right whichever of the two is mistaken about what is down.
     *
     * It writes its commands at the FRONT of this step's batch, so letting go comes before anything else the
     * step does. With ONE exception that the fuzz found the hard way (2026-11-29): if this step has already
     * emitted a press, an up placed in front of it would run BEFORE it, the button would go down after being
     * "released", and the machine would believe it was up. That is the stuck button this file exists to
     * prevent. So after a press the ups go at the END, where they undo it. Nothing calls `leave` after a
     * press any more (the belief check now runs first); the rule stays, because the next edit might.
     */
    const leave = (how: 'ups' | ReleaseReason, always = false): void => {
      const ups: OsCommand[] = [];
      if (how === 'ups') {
        if (held.left) ups.push({ op: 'button', button: 'left', down: false });
        if (held.ctrl) ups.push({ op: 'ctrl', down: false });
      } else if (held.left || held.ctrl || always) {
        ups.push({ op: 'release', reason: how });
      }
      const pressedThisStep = commands.some((c) => (c.op === 'button' || c.op === 'ctrl') && c.down);
      if (pressedThisStep) commands.push(...ups);
      else commands.unshift(...ups);
      const at = pointer.position() ?? (down ? { x: down.x, y: down.y } : null);
      if (phase === 'dragging' && at) events.push({ type: 'dragEnd', x: at.x, y: at.y, aborted: true });
      else if (phase === 'down' && at && how === 'ups') events.push({ type: 'click', x: at.x, y: at.y });
      if (phase === 'zooming') events.push({ type: 'zoomEnd' });
      if (phase === 'scrolling') events.push({ type: 'scrollEnd' });
      if (held.left) lastLeftUpAt = atMs;
      held.left = false;
      held.ctrl = false;
      // A click that was let go by the machine is not the first half of a double click.
      lastClick = null;
      forgetGesture();
      pointer.clutchOut();
      if (phase !== 'asleep') phase = 'present';
    };

    const indicatorNow = (): OsIndicator => {
      if (report?.blocked) return { state: 'blocked', reason: 'elevated-window' };
      switch (phase) {
        case 'asleep':
          return { state: 'asleep', reason: null };
        case 'present':
          return { state: 'present', reason };
        case 'down':
          return { state: 'down', reason: null };
        case 'dragging':
          return { state: 'dragging', reason: null };
        case 'closing':
          return { state: 'engaged', reason: 'closing' };
        case 'zooming':
          return { state: 'engaged', reason: 'zoom' };
        case 'scrolling':
          return { state: 'engaged', reason: 'scroll' };
        default: {
          // Over a window that can show an agent's prompt the hand may point, and the indicator says
          // why a pinch there does nothing.
          const at = pointer.position() ?? report?.cursor ?? null;
          const over = at !== null && (facts.agentRects ?? []).some((rect) => inRect(at, rect, config.confirmMarginPx));
          return { state: 'engaged', reason: over ? 'agent-surface' : null };
        }
      }
    };

    /**
     * Every return goes through here: the heartbeat and the indicator. `halted` when the latches decided.
     * It DECIDES nothing. A decision made here would be made after the gesture logic had already written
     * its commands, and could only be bolted onto the wrong end of them.
     */
    const finish = (halted?: OsIndicator): OsStepOutput => {
      // Proof of life, every step, while anything is held.
      if (held.left || held.ctrl) commands.push({ op: 'heartbeat' });
      return {
        commands,
        indicator: halted ?? indicatorNow(),
        events,
        progress,
        phase,
        held: { left: held.left, right: false, ctrl: held.ctrl },
        cursor: pointer.position(),
        pointerHand: pointerId,
        pose: poseOf(pointerId === null ? undefined : tracks.get(pointerId))
      };
    };

    // ════ 1. THE LATCHES. Facts can only make it safer. ═════════════════════════════════════════
    if (facts.emergencyStop) stopped = true;
    let rearmedNow = false;
    if (input.rearm && stopped && !facts.emergencyStop) {
      stopped = false;
      paused = true;
      pauseCause = 'rearmed';
      rearmedNow = true;
    }
    if (clockFault) {
      paused = true;
      pauseCause = 'clock';
    }
    if (!facts.enabled) {
      // Switched back on, it starts paused: "gesture mode starts paused after a clean check".
      paused = true;
      pauseCause = 'startup';
    }
    if (facts.paused) {
      paused = true;
      pauseCause = 'user';
    }
    if (input.resume && paused && !stopped && !rearmedNow && !clockFault && facts.enabled && !facts.paused) {
      paused = false;
      // Silence is counted from now: a daemon that never speaks reads as silent in 200 ms.
      lastHeardAt = atMs;
      silent = false;
    }

    // ════ 2. HALTED? Then let go and do nothing else. ═══════════════════════════════════════════
    const heard = frame !== null || input.alive === true;
    const cause: HaltCause | null = stopped ? 'emergency-stop' : !facts.enabled ? 'disabled' : paused ? pauseCause : null;
    if (cause !== haltCause) {
      if (cause !== null) {
        // Every new reason to be halted sends its own release, believed or not (S1).
        leave(RELEASE_FOR[cause], true);
        forgetHands();
        phase = 'asleep';
      } else if (haltCause === undefined) {
        // A new machine's first word is "let go", whatever was true at the last quit, even when that
        // first step is also the one that resumes it (S2).
        leave('paused', true);
      }
      haltCause = cause;
    }
    if (clockFault) {
      // Every stored time is on a clock that no longer exists.
      lastFrameAt = null;
      lastHeardAt = null;
      silent = false;
      mismatchSince = null;
      lastSeenAnything = null;
      yieldUntil = null;
    }
    lastAt = atMs;

    // S4, the real mouse wins. `physicalAt` comes from a low-level mouse hook that sees which movements
    // Windows did NOT mark as injected, so it is reliable: any stamp newer than the last one seen is a hand
    // on the real mouse. Noted on EVERY step, halted or not, so "newer" always means "since the last step".
    const stamp = report?.physicalAt ?? null;
    if (stamp !== null && Number.isFinite(stamp) && (lastPhysicalAt === null || stamp > lastPhysicalAt)) {
      const first = lastPhysicalAt === null;
      lastPhysicalAt = stamp;
      const age = atMs - stamp;
      // The second is counted from the movement itself when the two clocks agree about when that was, and
      // from now when they do not. The very first stamp has nothing to be newer than: it may be history
      // from before this machine existed, and history older than a yield is not a hand on the mouse.
      const from = age >= 0 && age < config.yieldMs ? stamp : atMs;
      if (!(first && age >= config.yieldMs)) yieldUntil = Math.max(yieldUntil ?? 0, from + config.yieldMs);
    }

    // Belief against the injector's report, BEFORE anything is decided this step, halted or not. The report
    // describes what was held when it was written, so it is compared with what this machine believed coming
    // in; a disagreement that outlives any report's staleness means one of the two is wrong, and it does not
    // matter which. Everything is let go, and the hands start again from PRESENT.
    if (report) {
      const differs = report.held.left !== held.left || report.held.ctrl !== held.ctrl || report.held.right;
      if (!differs) mismatchSince = null;
      else if (mismatchSince === null) mismatchSince = atMs;
      else if (atMs - mismatchSince >= config.heldMismatchMs) {
        leave('deadman', true);
        reason = 'settling';
        mismatchSince = null;
      }
    } else {
      mismatchSince = null;
    }

    if (cause !== null) {
      if (frame) lastFrameAt = atMs;
      if (heard) lastHeardAt = atMs;
      silent = false;
      return finish(cause === 'emergency-stop' ? { state: 'stopped', reason: 'emergency-stop' } : { state: 'paused', reason: cause });
    }

    // ════ 3. SILENCE. Nothing heard for 200 ms: let go, at once (S1). It does not latch. ═════════
    // Judged before this step's own message is counted: a frame arriving after a quarter of a second of
    // nothing does not excuse the quarter of a second. Everything is released whether or not anything is
    // believed held, every hand and gesture is forgotten, and nothing below runs until the daemon is heard.
    if (!silent && lastHeardAt !== null && atMs - lastHeardAt >= DAEMON_SILENCE_MS) {
      silent = true;
      leave('daemon-silent', true);
      forgetHands();
      phase = 'present';
      reason = 'daemon-silent';
    }
    if (heard) {
      lastHeardAt = atMs;
      // Heard again. Nothing is resumed and nothing was remembered: the hand in this frame, if there is one,
      // is a stranger that must come in by the ordinary route, and open before it may press (`openSeen`).
      silent = false;
    } else if (silent) {
      phase = 'present';
      reason = 'daemon-silent';
      return finish();
    }

    // ════ 4. THE FRAME, when there is one: the clocks it carries ════════════════════════════════
    if (frame) {
      const frameGap = lastFrameAt === null ? 0 : atMs - lastFrameAt;
      lastFrameAt = atMs;
      frameNo += 1;
      const captureMs = frame.t_capture_ns / 1e6;
      if (lastCaptureMs !== null) {
        const captured = captureMs - lastCaptureMs;
        // The daemon restarted, or repeated itself: its stamps say nothing, so the caller's clock stands in.
        sig += captured > 0 && captured <= SIGNAL_STEP_MAX_MS ? captured : Math.max(0, frameGap);
      }
      lastCaptureMs = captureMs;
      if (lastSpace !== null && lastSpace !== frame.frame) {
        // A calibration was pushed: every stored position is in a frame that no longer applies.
        leave('ups');
        forgetHands();
      }
      lastSpace = frame.frame;
    }

    // ════ 5. THE INJECTOR. Acted on with or without a frame: it does not wait for the camera. ════
    if (!report) {
      // No report: no desktop to clamp to and no cursor to start from. Nothing is driven.
      leave('deadman');
      forgetHands();
      if (frame) phase = frame.presence || frame.hands.length ? 'present' : 'asleep';
      reason = 'no-injector';
      return finish();
    }
    const key = desktopKey(report.desktop);
    let vetoed: IndicatorReason | null = null;
    if (lastDesktopKey !== null && key !== lastDesktopKey) {
      // S1: a display change. The pixel the button went down on may not exist any more.
      leave('display-changed', true);
      reason = 'display-changed';
      vetoed = 'display-changed';
    }
    lastDesktopKey = key;
    const yieldNow = yieldUntil !== null && atMs < yieldUntil;
    if (yieldNow && (!yielding || held.left || held.ctrl)) {
      leave('physical-mouse', true);
      reason = 'physical-mouse';
    }
    yielding = yieldNow;
    if (yielding) vetoed = 'physical-mouse';
    // S7: an elevated window ignores injected input, silently. Nothing stays held into it.
    if (report.blocked && !wasBlocked) leave('blocked-window');
    wasBlocked = report.blocked;
    // S6: a native confirmation box is open, and nobody can say where on the screen it is. So nothing
    // stays held and nothing is pressed or moved anywhere until it has closed. `leave` disarms: a pinch
    // held while the box closes is not a press, because a press needs an open hand seen first.
    const questionNow = facts.nativeQuestion === true;
    if (questionNow && (!questioning || held.left || held.ctrl)) {
      leave('blocked-window', true);
      reason = 'confirmation-open';
    }
    questioning = questionNow;
    if (questioning) vetoed = 'confirmation-open';

    // ════ 6. A STEP WITH NO FRAME: a tick, or a message the sanitiser refused. Move nothing. ═════
    // What is held is held, but not on the daemon's word alone: it may be "alive" and sending nothing
    // usable for as long as it likes, so the hand that has the pointer is let go once it has gone unseen
    // for `lostMs`, exactly as if the frames had come and it had not been in them.
    if (!frame) {
      if (pointerId !== null && atMs - pointerSeenAt >= config.lostMs) {
        leave('tracking-lost');
        tracks.delete(pointerId);
        pointerId = null;
        pointerPalm = null;
        challenger = null;
        pointer.resetPalm();
        reason = 'no-hand';
      }
      return finish();
    }

    // ════ 7. THE HANDS ══════════════════════════════════════════════════════════════════════════
    const box = boxFor(frame.frame, facts.calibration, config);
    // A hand is SEEN when the model is sure of it, or when it is at least half sure and the PICTURE is
    // clear: the daemon halves a hand's confidence when its 3D lift fails, and that is not the hand's fault.
    const seen = frame.hands.filter(
      (hand) => hand.conf >= config.minHandConf || (hand.conf >= config.minHandConf2d && handPicture(hand, vocab).clear)
    );
    // A hand is ACTED ON only when the daemon also placed it in depth (`handAnchored`). One it could not
    // anchor is somewhere along a line from the lens: its palm, which is the pointer, is a guess from how big
    // the hand looks. It is seen (the indicator says somebody is there) and that is all: it is not measured,
    // so it is never the pointer hand, never the other hand of a zoom, never a rival for the pointer, and it
    // presses nothing. If it IS the pointer hand that lost its anchor, that hand is "not in this frame" below:
    // the cursor is held where it is, and after `lostMs` of it everything is let go.
    const usable = seen.filter((hand) => handAnchored(hand, config.noAnchorConf));
    for (const hand of usable) measure(hand, atMs, frame.frame, box, facts.calibration);
    for (const [id, track] of tracks) {
      if (track.seenFrame !== frameNo && atMs - track.seenAt > config.lostMs && id !== pointerId) tracks.delete(id);
    }
    if (seen.length || frame.presence) lastSeenAnything = atMs;

    const eligible = (track: Track): boolean => track.inBox && track.facing && !track.onKeys;
    const present = (id: number | null): Track | null => {
      const track = id === null ? undefined : tracks.get(id);
      return track && track.seenFrame === frameNo ? track : null;
    };

    // ── which hand points ───────────────────────────────────────────────────────────────────────
    let hand = present(pointerId);
    if (!hand && pointerId !== null && pointerPalm) {
      // Lost and found under a new id: the same hand if it is where the old one was (hand-frame.ts: "a hand
      // that is lost and found gets a new id").
      let best = config.adoptRadiusM;
      let adopted: Track | null = null;
      for (const candidate of usable) {
        const born = present(candidate.id);
        const d = distance3(candidate.palm, pointerPalm);
        // Only an id that did not exist a frame ago: a hand that was already there is the OTHER hand.
        if (born && born.bornFrame === frameNo && d <= best) {
          best = d;
          adopted = born;
        }
      }
      if (adopted) {
        const old = tracks.get(pointerId);
        if (old) {
          // The hand's history comes with it: a pinch in progress is still the same pinch.
          adopted.pinched = old.pinched;
          adopted.middlePinched = old.middlePinched;
          adopted.pose = old.pose;
          adopted.pose2 = old.pose2;
          adopted.reading = old.reading ?? adopted.reading;
          adopted.openAt = old.openAt;
          adopted.inBox = old.inBox || adopted.inBox;
          adopted.facing = old.facing || adopted.facing;
          tracks.delete(pointerId);
        }
        pointerId = adopted.id;
        hand = adopted;
      }
    }
    if (hand) {
      // The incumbent keeps the pointer unless another hand has the better claim, CONTINUOUSLY, for
      // `handoverMs`. A watch flag or an eligibility that flickers for a frame therefore moves nothing.
      const incumbent = hand;
      let rival: Track | null = null;
      for (const candidate of usable) {
        const other = candidate.id === incumbent.id ? null : present(candidate.id);
        if (!other) continue;
        const byWatch = other.hand.watch && !incumbent.hand.watch;
        const byNeed = !incumbent.hand.watch && !other.hand.watch && !eligible(incumbent) && eligible(other);
        if (byWatch || (byNeed && !rival)) rival = other;
      }
      if (!rival) challenger = null;
      else if (!challenger || challenger.id !== rival.id) challenger = { id: rival.id, since: atMs };
      else if (atMs - challenger.since >= config.handoverMs) {
        leave('ups');
        pointer.resetPalm();
        pointerId = rival.id;
        hand = rival;
        challenger = null;
      }
    } else if (pointerId === null) {
      // Nobody has it. The watch hand; else a hand that could engage; else the preferred side; else the surer; else the older.
      const score = (track: Track): number =>
        (track.hand.watch ? 8 : 0) + (eligible(track) ? 4 : 0) + (track.hand.side === config.preferredSide ? 2 : 0) + track.hand.conf;
      let best: Track | null = null;
      for (const candidate of usable) {
        const track = present(candidate.id);
        if (!track) continue;
        if (!best || score(track) > score(best) || (score(track) === score(best) && track.id < best.id)) best = track;
      }
      if (best) {
        pointerId = best.id;
        hand = best;
        challenger = null;
        pointer.resetPalm();
      }
    }

    // ── the pointer hand is not in this frame ───────────────────────────────────────────────────
    if (!hand) {
      if (pointerId !== null) {
        // `presence` true: the model dropped a frame, the hand is still there. COAST: hold, do not move.
        // `presence` false: depth agrees nothing is there. A much shorter grace, then let go.
        // The pointer hand SEEN but not anchored in depth this frame is still there too: coast, as for a dropped frame.
        const shown = seen.some((candidate) => candidate.id === pointerId);
        const limit = frame.presence || shown ? config.lostMs : config.goneMs;
        if (atMs - pointerSeenAt < limit) {
          pointer.hold(atMs);
          if (phase === 'present') reason = 'coasting';
          return finish();
        }
        leave('tracking-lost');
        tracks.delete(pointerId);
        pointerId = null;
        pointerPalm = null;
        challenger = null;
        pointer.resetPalm();
      }
      // A hand that is seen and could not be placed in depth is still somebody: PRESENT, never ASLEEP.
      const nobody = !frame.presence && !seen.length && (lastSeenAnything === null || atMs - lastSeenAnything >= config.asleepMs);
      phase = nobody ? 'asleep' : 'present';
      reason = 'no-hand';
      return finish();
    }
    pointerSeenAt = atMs;
    pointerPalm = hand.hand.palm;
    if (phase === 'asleep') phase = 'present';

    const sample = pointer.observe(hand.hand.palm, frame.frame, sig);
    // The other hand: the one a zoom in progress was started with, else the surer of whatever else is in view.
    let helper: Track | null = zoom ? present(zoom.helperId) : null;
    if (!zoom) {
      for (const candidate of usable) {
        const other = candidate.id === hand.id ? null : present(candidate.id);
        if (other && (!helper || other.hand.conf > helper.hand.conf)) helper = other;
      }
    }
    if (helper) {
      const raw = distance3(hand.hand.palm, helper.hand.palm);
      separation = separation ? { value: separation.value + emaAlpha(sig - separation.sig, config.separationTauMs) * (raw - separation.value), sig } : { value: raw, sig };
    } else if (!zoom) {
      separation = null;
    }
    progress = { aperture: hand.tipsOk ? hand.aperture : null, apertureRate: hand.tipsOk ? hand.rate : null, separation: separation?.value ?? null };

    const pressVeto = (target: Point, button: 'left' | 'right' = 'left'): MisfireReason | null => {
      if (report.blocked) return 'blocked-window';
      // S6: in a console or a terminal a RIGHT click pastes, and a paste can answer a prompt that is
      // waiting there. So no right click while one is in front. A left click only selects, and stays.
      if (button === 'right' && report.console === true) return 'blocked-window';
      // S6: a window of ours that can show an agent's prompt is not pressed, wherever the press lands.
      for (const rect of facts.agentRects ?? []) {
        if (inRect(target, rect, config.confirmMarginPx) || inRect(report.cursor, rect, config.confirmMarginPx)) return 'confirmation-window';
      }
      // S6, the native box: it could be anywhere, so every press is one that would land on it.
      if (facts.nativeQuestion === true) return 'confirmation-window';
      // S6. Tested where the press would land AND where Windows says the cursor really is.
      for (const rect of facts.confirmRects) {
        if (inRect(target, rect, config.confirmMarginPx) || inRect(report.cursor, rect, config.confirmMarginPx)) return 'confirmation-window';
      }
      return null;
    };
    const moveTo = (stepTo: { x: number; y: number; moved: boolean } | null): void => {
      if (stepTo?.moved) commands.push({ op: 'move', x: stepTo.x, y: stepTo.y });
    };

    // ════ 8. A ZOOM IN PROGRESS ═════════════════════════════════════════════════════════════════
    if (phase === 'zooming' && zoom) {
      const other = present(zoom.helperId);
      const inZone = (track: Track): boolean => track.inBox && !track.onKeys;
      let over = vetoed !== null || report.blocked || !inZone(hand) || (other !== null && !inZone(other));
      if (other) {
        zoom.helperSeenAt = atMs;
        if (config.zoomStart === 'pinch') over ||= !hand.pinched || !other.pinched;
        else over ||= !palmsFacing(hand.hand, other.hand, config.zoomFacingExitDeg);
      } else if (atMs - zoom.helperSeenAt >= (frame.presence ? config.lostMs : config.goneMs)) {
        leave('tracking-lost');
        reason = 'settling';
        return finish();
      }
      if (over) {
        leave('ups');
        reason = vetoed ?? 'settling';
        return finish();
      }
      if (other && separation) {
        const change = separation.value - zoom.base;
        // The dead band is subtracted, not skipped: leaving it starts from zero rather than with a lurch.
        const beyond = Math.sign(change) * Math.max(0, Math.abs(change) - config.zoomDeadbandM);
        const want = beyond / config.zoomNotchM;
        // Whole notches only; what is left over stays in `want - sent` and is not lost.
        const notches = Math.trunc(want - zoom.sent);
        if (notches !== 0) {
          if (!held.ctrl) {
            // Ctrl goes down only when the first notch is due: tremor inside the dead band never touches a key.
            commands.push({ op: 'ctrl', down: true });
            held.ctrl = true;
          }
          commands.push({ op: 'wheel', dy: notches * WHEEL_NOTCH, dx: 0 });
          zoom.sent += notches;
          events.push({ type: 'zoomStep', direction: notches > 0 ? 'in' : 'out', notches: Math.abs(notches) });
        }
      }
      return finish();
    }

    // ════ 9. THE CLUTCH ═════════════════════════════════════════════════════════════════════════
    const offered = eligible(hand) && vetoed === null;
    if (!offered) {
      // Dropping or turning the hand is lifting the mouse. Whatever was held is let go, first.
      if (phase !== 'present') leave('ups');
      eligibleSince = null;
      reason = vetoed ?? (hand.onKeys ? 'keyboard' : !hand.inBox ? 'outside-box' : 'palm-away');
      // 'palms': two open hands turned to face each other are not pointing, and may be starting a zoom.
      if (vetoed === null && !report.blocked && config.zoomStart === 'palms' && helper) tryPalmsZoom(hand, helper, atMs);
      else zoomStillSince = null;
      return finish();
    }
    if (phase === 'present') {
      // A hand still on its way somewhere is not yet offering to point: the dwell starts when it has slowed.
      if (hand.speed > config.engageStillSpeed) eligibleSince = null;
      else eligibleSince ??= atMs;
      if (eligibleSince === null || atMs - eligibleSince < config.engageDwellMs) {
        reason = 'settling';
        return finish();
      }
      // The clutch closes on the REAL cursor: engaging moves nothing.
      moveTo(pointer.clutchIn(report.cursor, report.desktop, atMs));
      phase = 'engaged';
      // A hand that arrives already pinched has not pressed anything. It must open first (section 12 arms it).
      armed = false;
      middleArmed = false;
      return finish();
    }

    // ════ 10. BUTTON HELD: DOWN and DRAGGING ════════════════════════════════════════════════════
    if ((phase === 'down' || phase === 'dragging') && down) {
      const tipsLost = !hand.tipsOk && hand.tipsBadSince !== null && atMs - hand.tipsBadSince >= config.lostMs;
      if (!hand.pinched || tipsLost) {
        // RELEASE. The up goes first; it lands where the cursor already is.
        const at = pointer.position() ?? { x: down.x, y: down.y };
        if (tipsLost) {
          // The fingertips have not been believed for `lostMs`: the pinch cannot be vouched for any longer.
          leave('tracking-lost');
          reason = 'settling';
          return finish();
        }
        commands.push({ op: 'button', button: 'left', down: false });
        held.left = false;
        lastLeftUpAt = atMs;
        if (phase === 'dragging') {
          events.push({ type: 'dragEnd', x: at.x, y: at.y, aborted: false });
          lastClick = null;
        } else if (down.count === 2) {
          events.push({ type: 'doubleClick', x: at.x, y: at.y });
          lastClick = null;
        } else {
          events.push({ type: 'click', x: at.x, y: at.y });
          lastClick = { downAt: down.at, x: down.x, y: down.y };
        }
        down = null;
        phase = 'engaged';
        armed = true;
        moveTo(pointer.follow(report.desktop, atMs));
        return finish();
      }
      if (phase === 'down') {
        /*
         * How far has the palm travelled SINCE CONTACT? Not the pointer filter's answer: that filter is still
         * catching up with whatever the hand did while it closed, and its tail arrives after contact. Measured
         * on the synthetic hand, a palm that drifted 25 mm during a pinch and then stopped dead "travelled"
         * past the slop on its tail alone, and every such click became a drag. So travel is its own estimate,
         * born at contact with no memory of before it: the raw palm against where the raw palm was, smoothed
         * from zero.
         */
        const a = emaAlpha(sig - down.sig, config.dragTauMs);
        down.dx += a * (hand.hand.palm[0] - down.palmX - down.dx);
        down.dy += a * (hand.hand.palm[1] - down.palmY - down.dy);
        down.sig = sig;
        if (Math.hypot(down.dx, down.dy) > config.dragSlopM) {
          phase = 'dragging';
          events.push({ type: 'dragStart', x: down.x, y: down.y });
          // The cursor follows from HERE. The slop is not replayed, so a drag starts without a lurch.
        }
      }
      if (phase === 'dragging') moveTo(pointer.follow(report.desktop, atMs));
      else pointer.hold(atMs);
      return finish();
    }

    // ════ 11. SCROLLING (the grab; only reachable with the flag on) ═════════════════════════════
    if (phase === 'scrolling' && scroll) {
      if (!hand.middlePinched) {
        events.push({ type: 'scrollEnd' });
        scroll = null;
        phase = 'engaged';
        moveTo(pointer.follow(report.desktop, atMs));
        return finish();
      }
      // Content follows the hand, as if grabbed: hand down is content down, which is the wheel turning UP.
      scroll.y += (sample.dy / config.scrollNotchM) * WHEEL_NOTCH;
      scroll.x -= (sample.dx / config.scrollNotchM) * WHEEL_NOTCH;
      // `|| 0`: truncating a small negative gives -0, and a wheel command should carry a plain zero.
      const dy = Math.trunc(scroll.y / WHEEL_NOTCH) * WHEEL_NOTCH || 0;
      const dx = Math.trunc(scroll.x / WHEEL_NOTCH) * WHEEL_NOTCH || 0;
      if ((dy !== 0 || dx !== 0) && !report.blocked) {
        commands.push({ op: 'wheel', dy, dx });
        scroll.y -= dy;
        scroll.x -= dx;
      }
      pointer.hold(atMs);
      return finish();
    }

    // ════ 12. ENGAGED and CLOSING ═══════════════════════════════════════════════════════════════
    const fisted = isFist(hand);
    if (v2) {
      // An OPEN hand, seen while engaged, is what every button waits for (the header, decision 5). It also
      // re-arms the right click, unless the left button came up only a moment ago (decision 3).
      if (hand.pose2 === 'open') {
        openSeen = true;
        if (lastLeftUpAt === null || atMs - lastLeftUpAt >= config.rightAfterLeftMs) rightArmed = true;
      }
      if (fisted) {
        // A fist disarms the left button until the hand has OPENED again: opening one carries the fingertips
        // back past the thumb, through the very shape of a tap, and slowly enough that no rate gives it away.
        // "Not pinched" is not enough to re-arm on the way out; an open hand is.
        armed = false;
        middleArmed = false;
        openSeen = false;
      } else if (openSeen) {
        if (!hand.pinched) armed = true;
        if (!hand.middlePinched) middleArmed = true;
      }
    } else {
      // v1. The button is armed by a hand that is not pinched, and is not a FIST. A fist's thumb sits clear of
      // its index tip, so by aperture alone it looks "open"; and opening it carries the index tip back past the
      // thumb slowly enough, at the moment of contact, that no rate gives it away (measured: 0.5 to 0.8 a
      // second against the 1.5 threshold). So a settled fist arms nothing, and opening one is not a click.
      if (!hand.pinched && !fisted) armed = true;
      if (!hand.middlePinched && !fisted) middleArmed = true;
    }

    /** Where a press made now would land: the rewind, to where the cursor was when the fingers started closing. */
    const rewound = (): Point => {
      const here = pointer.position() ?? report.cursor;
      return (runFresh(hand.fallSince, hand.fallUntil, atMs) ? pointer.cursorAt(hand.fallSince - config.rewindLeadMs) : null) ?? here;
    };

    /**
     * Press the left button at `aim`, or refuse and say why. `tap` is a tap that was judged late, after
     * the fingers had already opened again: its down and up leave in ONE batch, so it is never held.
     * Returns false when the press was refused.
     */
    const pressLeft = (aim: Point, tap: boolean): boolean => {
      // THE SNAP: a second press soon after and near the first lands exactly on the first.
      const second = lastClick !== null && atMs - lastClick.downAt <= config.doubleClickMs && Math.hypot(aim.x - lastClick.x, aim.y - lastClick.y) <= config.doubleClickSnapPx;
      const target = second && lastClick ? { x: lastClick.x, y: lastClick.y } : aim;
      const veto = pressVeto(target);
      if (veto) {
        events.push({ type: 'misfireSuppressed', gesture: 'left', reason: veto });
        lastClick = null;
        return false;
      }
      const placed = pointer.place(target, report.desktop, atMs);
      moveTo(placed);
      const at = placed ?? target;
      const count: 1 | 2 = second ? 2 : 1;
      // Any left press disarms the right click: only an open hand, seen a moment after the release, re-arms it.
      if (v2) rightArmed = false;
      if (tap) {
        commands.push({ op: 'button', button: 'left', down: true }, { op: 'button', button: 'left', down: false });
        lastLeftUpAt = atMs;
        events.push({ type: 'press', x: at.x, y: at.y, count }, second ? { type: 'doubleClick', x: at.x, y: at.y } : { type: 'click', x: at.x, y: at.y });
        lastClick = second ? null : { downAt: atMs, x: at.x, y: at.y };
        return true;
      }
      commands.push({ op: 'button', button: 'left', down: true });
      held.left = true;
      down = { at: atMs, x: at.x, y: at.y, palmX: hand.hand.palm[0], palmY: hand.hand.palm[1], dx: 0, dy: 0, sig, count };
      events.push({ type: 'press', x: at.x, y: at.y, count });
      phase = 'down';
      return true;
    };

    // ── v2: a contact that is waiting to be judged (the header, decision 3) ─────────────────────
    if (pending) {
      const two = hand.two ?? 0;
      const further = two - pending.curl;
      const moving = Math.abs(hand.gripRate) > config.gripOnsetRate || Math.abs(hand.twoRate) > config.gripOnsetRate;
      if (moving) pending.stillSince = null;
      else pending.stillSince ??= atMs;
      const settled = pending.stillSince !== null && atMs - pending.stillSince >= config.pendingSettleMs;
      const expired = atMs - pending.since >= config.pinchPendingMs;
      if (fisted || two >= vocab.pinchMaxCurl || further >= config.pendingFoldCurlNow || (expired && !settled && further >= config.pendingFoldCurl)) {
        // The two fingers went on folding: the hand was closing, and this was never a tap.
        pending = null;
        armed = false;
        phase = 'engaged';
        closingSince = null;
        events.push({ type: 'misfireSuppressed', gesture: 'left', reason: 'whole-hand' });
      } else if (!hand.pinched) {
        // They opened again instead: it was a tap, over before it could be judged. Its click, whole.
        const aim = pending.target;
        pending = null;
        phase = 'engaged';
        closingSince = null;
        pressLeft(aim, true);
        pointer.hold(atMs);
        return finish();
      } else if (settled || expired) {
        // Every finger has stopped (or the wait is up, and the two have not gone on folding): a press, late.
        const aim = pending.target;
        pending = null;
        phase = 'engaged';
        closingSince = null;
        if (pressLeft(aim, false)) return finish();
      } else {
        phase = 'closing';
        pointer.hold(atMs);
        return finish();
      }
    }

    // ── 'pinch' zoom: both hands pinched, and the pointer hand's pinch has not become a button ──
    const helperOffered = helper !== null && eligible(helper);
    if (config.zoomStart === 'pinch' && helper && helperOffered && !report.blocked && hand.pinched && helper.pinched && separation) {
      startZoom(helper, atMs);
      return finish();
    }

    // ── contact ─────────────────────────────────────────────────────────────────────────────────
    // A fist being made or opened carries the fingertips past the thumb. That is not a finger meeting it.
    const wholeHand = Math.abs(hand.gripRate) > config.gripRate;
    // The scroll grab is thumb to MIDDLE with the index somewhere else. In v2 the index must be plainly
    // clear of the thumb, or it is the two-finger tap.
    const grabbing = hand.middlePinched && middleArmed && (hand.middle ?? 1) < (hand.index ?? 1) && (!v2 || (hand.index ?? 0) > config.pinchOff);
    if (config.scrollGrab && grabbing) {
      middleArmed = false;
      armed = false;
      if (!wholeHand) {
        closingSince = null;
        scroll = { x: 0, y: 0 };
        phase = 'scrolling';
        events.push({ type: 'scrollStart' });
        pointer.hold(atMs);
        return finish();
      }
    }
    if (!v2 && hand.pinched && armed && wholeHand) {
      // v1. Swallowed: nothing is pressed, and nothing will be until the fingers have opened and closed again.
      armed = false;
      events.push({ type: 'misfireSuppressed', gesture: 'left', reason: 'whole-hand' });
    }
    if (hand.pinched && armed) {
      armed = false;
      closingSince = null;
      phase = 'engaged';
      // With the 'pinch' zoom, a pointer-hand pinch made while the other hand is pinching (or about to) is
      // half of a zoom, not a click: it is swallowed here and the zoom starts when both have closed.
      const zoomHalf = config.zoomStart === 'pinch' && helper !== null && helperOffered && (helper.pinched || (helper.aperture ?? 1) < config.pinchOff || helper.rate < -config.closingRate);
      if (!zoomHalf) {
        // THE REWIND: where the cursor was when the fingers started closing, not where the hand drifted to.
        const aim = rewound();
        if (v2 && Math.abs(hand.gripRate) > config.gripOnsetRate) {
          // The ring and little finger are moving too: a tap, or a fist on its way. Wait and see, cursor frozen.
          // How curled the two fingers are NOW: the smoothed value lags a quick tap, so the frame's own reading
          // is taken when it is the higher. Whatever they do from here is measured against this.
          const curlNow = hand.reading ? (hand.reading.curl.index + hand.reading.curl.middle) / 2 : 0;
          pending = { since: atMs, target: aim, curl: Math.max(hand.two ?? 0, curlNow), stillSince: null };
          phase = 'closing';
          closingSince = atMs;
          pointer.hold(atMs);
          return finish();
        }
        if (pressLeft(aim, false)) return finish();
      }
    }

    // ── the right click: a fist (v1: a peace sign), once, after a dwell with the palm still ──────
    if (!v2 && hand.pose === 'open') rightArmed = true;
    const signHeld = v2 ? hand.pose2 === 'fist' : hand.pose === 'peace';
    if (signHeld) {
      // A settled sign is past changing shape: the freeze below has nothing more to wait for.
      phase = 'engaged';
      closingSince = null;
      if (!peace) {
        const fromOpen = hand.openAt !== null && atMs - hand.openAt <= config.fromOpenMs;
        // The same rewind as the pinch: where the cursor was when the hand BEGAN changing shape. Forming the
        // sign moves the palm too, and the ring remembers 200 ms, which is about what forming it takes.
        const began = runFresh(hand.reshapeSince, hand.reshapeUntil, atMs) ? hand.reshapeSince - config.rewindLeadMs : null;
        peace = { since: atMs, stillSince: null, fromOpen, aim: began === null ? null : pointer.cursorAt(began) };
      }
      if (hand.speed > config.rightStillSpeed) peace.stillSince = null;
      else peace.stillSince ??= atMs;
      if (rightArmed && peace.stillSince !== null && atMs - peace.stillSince >= config.rightDwellMs) {
        // Once per sign, whether it fires or is refused. Re-armed only by an open hand.
        rightArmed = false;
        const target = peace.aim ?? pointer.position() ?? report.cursor;
        const veto: MisfireReason | null = peace.fromOpen ? pressVeto(target, 'right') : v2 ? 'fist-in-passing' : 'peace-in-passing';
        if (veto) {
          events.push({ type: 'misfireSuppressed', gesture: 'right', reason: veto });
        } else {
          const placed = pointer.place(target, report.desktop, atMs);
          moveTo(placed);
          const at = placed ?? target;
          // Down and up in one batch: the right button is never held across a step, so it cannot be left down.
          commands.push({ op: 'button', button: 'right', down: true }, { op: 'button', button: 'right', down: false });
          events.push({ type: 'rightClick', x: at.x, y: at.y });
        }
      }
      // How far through the dwell the hand is: the ring the indicator draws. Present only while a right
      // click is still to come (the sign held still, not yet fired), so it empties the step it fires.
      if (rightArmed && peace.stillSince !== null) {
        const through = config.rightDwellMs > 0 ? (atMs - peace.stillSince) / config.rightDwellMs : 1;
        progress = { ...progress, dwell: Math.min(1, Math.max(0, through)) };
      }
      pointer.hold(atMs);
      return finish();
    }
    peace = null;

    // ── closing: the cursor freezes while the aperture falls fast, or the whole hand changes shape ─
    if (phase === 'closing') {
      const eased = hand.rate > -config.closingOnsetRate && Math.abs(hand.gripRate) < config.gripOnsetRate;
      if (closingSince === null || eased || atMs - closingSince > config.closingMaxMs) {
        phase = 'engaged';
        closingSince = null;
      }
    } else if ((armed && hand.tipsOk && !hand.pinched && hand.rate < -config.closingRate) || wholeHand) {
      phase = 'closing';
      closingSince = atMs;
    }
    if (phase === 'closing') {
      pointer.hold(atMs);
      return finish();
    }

    // ── nothing else is happening: the cursor follows the palm ──────────────────────────────────
    zoomStillSince = null;
    // "Move: open hand." A hand settled into a fist is making a sign, and a sign carried across the box does
    // not drag the cursor with it (v1: nor does one pointing finger). In v2 the two-finger point DOES keep the
    // cursor: on the desktop it is a pointing posture and nothing more. A hand merely unsure still points.
    if (fisted || (!v2 && hand.pose === 'point')) pointer.hold(atMs);
    else moveTo(pointer.follow(report.desktop, atMs));
    return finish();

    // ── helpers that need this step's scope ─────────────────────────────────────────────────────

    function startZoom(other: Track, now: number): void {
      // Whatever the pointer was doing ends first. Nothing is held here (a held button never reaches this line).
      leave('ups');
      zoom = { helperId: other.id, helperSeenAt: now, base: separation?.value ?? distance3(hand!.hand.palm, other.hand.palm), sent: 0 };
      phase = 'zooming';
      events.push({ type: 'zoomStart' });
    }

    function tryPalmsZoom(a: Track, b: Track, now: number): void {
      const ready =
        a.inBox && b.inBox && !a.onKeys && !b.onKeys &&
        isOpen(a) && isOpen(b) &&
        palmsFacing(a.hand, b.hand, config.zoomFacingDeg) &&
        a.speed < config.zoomStillSpeed && b.speed < config.zoomStillSpeed;
      if (!ready) {
        zoomStillSince = null;
        return;
      }
      zoomStillSince ??= now;
      if (now - zoomStillSince >= config.zoomStillMs) {
        zoomStillSince = null;
        startZoom(b, now);
      }
    }
  }

  /** Update what is remembered about one hand from this frame. */
  function measure(hand: FrameHand, atMs: number, space: FrameSpace, box: { centre: Vec3Tuple; half: Vec3Tuple }, calibration: DaemonCalibration | null): void {
    let track = tracks.get(hand.id);
    const fresh = !track || atMs - track.seenAt > config.lostMs;
    if (!track || fresh) {
      track = {
        id: hand.id, seenAt: atMs, sig, seenFrame: frameNo, bornFrame: frameNo, hand,
        aperture: null, middle: null, index: null, tier: null, rate: 0, pinched: false, middlePinched: false,
        fallSince: null, fallUntil: null, grip: null, gripRate: 0, two: null, twoRate: 0, reshapeSince: null, reshapeUntil: null, tipsOk: false, tipsBadSince: null,
        posterior: null, pose: null, reading: null, features: null, pose2: null, pose2Next: null, openAt: null,
        smooth: [hand.palm[0], hand.palm[1], hand.palm[2]], speed: 0,
        inBox: false, onKeys: false, facing: false
      };
      tracks.set(hand.id, track);
    }
    const dt = fresh ? 0 : Math.max(0, sig - track.sig);
    track.hand = hand;
    track.seenAt = atMs;
    track.sig = sig;
    track.seenFrame = frameNo;

    // ── the palm: where it is, how fast, and whether it is offered to the screen ────────────────
    const a = emaAlpha(dt, config.poseTauMs);
    const before: Vec3Tuple = [track.smooth[0], track.smooth[1], track.smooth[2]];
    if (fresh) track.smooth = [hand.palm[0], hand.palm[1], hand.palm[2]];
    else for (let k = 0; k < 3; k++) track.smooth[k] = before[k]! + a * (hand.palm[k]! - before[k]!);
    if (dt > 0) track.speed += a * (distance3(track.smooth, before) / (dt / 1000) - track.speed);
    track.inBox = insideBox(hand.palm, box, track.inBox ? config.boxExitMarginM : 0);
    track.onKeys = overKeyboard(hand, space, calibration, config, track.onKeys);
    // In the desk frame the screen is toward -z; in the camera frame the lens is. Either way: the normal's -z.
    const normalLength = Math.hypot(hand.palm_normal[0], hand.palm_normal[1], hand.palm_normal[2]);
    const toward = normalLength > 0.5 ? -hand.palm_normal[2] / normalLength : -1;
    track.facing = toward >= cosDeg(track.facing ? config.palmExitDeg : config.palmEnterDeg);

    // ── the one classifier (hand-vocab.ts): what it measured, and the pose it names ─────────────
    let features: HandFeatures | null = null;
    try {
      features = handFeatures(hand, vocab);
    } catch {
      features = null;
    }
    const reading = features ? readingFrom(hand, features, fresh ? null : track.reading?.pose ?? null, vocab) : null;
    track.features = features;
    track.reading = reading;
    // A pose is acted on once it has been read for `poseSettleMs`: one misread frame names nothing. A hand
    // that could not be read keeps the pose it had.
    if (reading) {
      if (track.pose2 === null) {
        track.pose2 = reading.pose;
        track.pose2Next = null;
      } else if (reading.pose === track.pose2) {
        track.pose2Next = null;
      } else if (!track.pose2Next || track.pose2Next.pose !== reading.pose) {
        track.pose2Next = { pose: reading.pose, since: atMs };
      } else if (atMs - track.pose2Next.since >= config.poseSettleMs) {
        track.pose2 = reading.pose;
        track.pose2Next = null;
      }
    }
    if (v2 && track.pose2 === 'open' && reading?.pose === 'open') track.openAt = atMs;

    // ── the pinch: aperture, its rate, two thresholds ───────────────────────────────────────────
    // WHICH distance is the pinch depends on the vocabulary; WHERE it came from is hand-vocab.ts's decision
    // (measured depth, else the clear picture, else unmeasured depth), and only the last needs the
    // fingertips' own confidence before it is believed.
    const jointConf = (id: number): number => hand.joint_conf[id] ?? 0;
    const believed = (tier: DistanceTier | null, ...tips: number[]): boolean =>
      tier === 'measured' || tier === 'picture' || tips.every((id) => jointConf(id) >= config.minTipConf);
    const raw = v2 ? features?.aperture2 ?? Number.NaN : features ? features.apertureIndex : apertureOf(hand, 'index');
    const tier: DistanceTier | null = features ? (v2 ? features.apertureTier : features.apertureIndexTier) : null;
    const tipsOk = Number.isFinite(raw) && (v2 ? believed(tier, THUMB_TIP, INDEX_TIP, MIDDLE_TIP) : believed(tier, THUMB_TIP, INDEX_TIP));
    track.tipsOk = tipsOk;
    if (!tipsOk) {
      // Not believed: the pinch stays as it was, neither pressed nor released, and nothing is "closing".
      track.tipsBadSince ??= atMs;
      track.rate = 0;
      track.fallSince = null;
      track.fallUntil = null;
    } else {
      track.tipsBadSince = null;
      // A change of SOURCE (the picture to the joints, or back) is a seam: the two do not read alike to the
      // last hundredth, and the step between them is not the fingers moving. The smoothing starts again from
      // this frame and the rate is left where it was.
      const seam = track.tier !== null && tier !== track.tier;
      const previous = seam ? null : track.aperture;
      track.tier = tier;
      track.aperture = previous === null ? raw : previous + emaAlpha(dt, config.apertureTauMs) * (raw - previous);
      if (previous !== null && dt > 0) {
        track.rate += emaAlpha(dt, config.rateTauMs) * ((track.aperture - previous) / (dt / 1000) - track.rate);
      }
      if (v2) {
        // ON needs the distance AND the shape (two fingers together, bent to the thumb, not folded into the
        // palm: `pinch2`). OFF needs only the distance, so a shape that wavers never drops a held button.
        if (!track.pinched && track.aperture < config.pinchOn && reading?.pose === 'pinch2') track.pinched = true;
        else if (track.pinched && track.aperture > config.pinchOff) track.pinched = false;
      } else if (track.aperture < config.pinchOn) track.pinched = true;
      else if (track.aperture > config.pinchOff) track.pinched = false;
      [track.fallSince, track.fallUntil] = noteRun(track.fallSince, track.fallUntil, track.rate < -config.closingOnsetRate, atMs);
    }
    // Thumb to one fingertip, each on its own: the scroll grab compares the two.
    const single = (value: number, tierOf: DistanceTier | null, tip: number, was: number | null): number | null =>
      Number.isFinite(value) && believed(tierOf, THUMB_TIP, tip) ? (was === null ? value : was + emaAlpha(dt, config.apertureTauMs) * (value - was)) : was;
    const middleBefore = track.middle;
    track.middle = single(features ? features.apertureMiddle : apertureOf(hand, 'middle'), features?.apertureMiddleTier ?? null, MIDDLE_TIP, track.middle);
    track.index = single(features ? features.apertureIndex : apertureOf(hand, 'index'), features?.apertureIndexTier ?? null, INDEX_TIP, track.index);
    if (track.middle !== null && (track.middle !== middleBefore || middleBefore === null)) {
      if (track.middle < config.pinchOn) track.middlePinched = true;
      else if (track.middle > config.pinchOff) track.middlePinched = false;
    }

    // ── the shape: the grip (ring and little finger) and its rate, and how folded the other two are ──
    let grip: number | null = null;
    let posterior: Posterior | null = null;
    if (v2) {
      if (features) grip = (features.curl.ring + features.curl.little) / 2;
    } else {
      // v1: the grip and the pose from the same model as the webcam engine.
      const shape = handShape(hand);
      grip = shape?.grip ?? null;
      posterior = shape?.posterior ?? null;
    }
    if (grip !== null) {
      const previous = track.grip;
      track.grip = previous === null ? grip : previous + emaAlpha(dt, config.gripTauMs) * (grip - previous);
      if (previous !== null && dt > 0) track.gripRate += emaAlpha(dt, config.gripRateTauMs) * ((track.grip - previous) / (dt / 1000) - track.gripRate);
      [track.reshapeSince, track.reshapeUntil] = noteRun(track.reshapeSince, track.reshapeUntil, Math.abs(track.gripRate) > config.gripOnsetRate, atMs);
    }
    if (features) {
      const two = (features.curl.index + features.curl.middle) / 2;
      const previous = track.two;
      track.two = previous === null ? two : previous + emaAlpha(dt, config.gripTauMs) * (two - previous);
      if (previous !== null && dt > 0) track.twoRate += emaAlpha(dt, config.gripRateTauMs) * ((track.two - previous) / (dt / 1000) - track.twoRate);
    }
    if (posterior) {
      const p = emaAlpha(dt, config.poseTauMs);
      const next = {} as Posterior;
      for (const c of POSE_CLASSES) next[c] = track.posterior === null ? posterior[c] : track.posterior[c] + p * (posterior[c] - track.posterior[c]);
      track.posterior = next;
      const top = argmax(next);
      let settled = track.pose;
      if (settled !== null && next[settled] < config.poseExit) settled = null;
      if (top.pose !== settled && top.p >= config.poseEnter) settled = top.pose;
      track.pose = settled;
      if (settled === 'open') track.openAt = atMs;
    }
  }

  return { step };
}

/**
 * Are two palms turned toward each other? Each normal must lie within `degrees` of the line to the
 * other palm. Two hands held up to the screen side by side are 90 degrees from it, and are not.
 */
export function palmsFacing(a: FrameHand, b: FrameHand, degrees: number): boolean {
  const between = distance3(a.palm, b.palm);
  if (!(between > 1e-6)) return false;
  const u: Vec3Tuple = [(b.palm[0] - a.palm[0]) / between, (b.palm[1] - a.palm[1]) / between, (b.palm[2] - a.palm[2]) / between];
  const dot = (n: Vec3Tuple, sign: number): number => sign * (n[0] * u[0] + n[1] * u[1] + n[2] * u[2]);
  const limit = cosDeg(degrees);
  return dot(a.palm_normal, 1) >= limit && dot(b.palm_normal, -1) >= limit;
}
