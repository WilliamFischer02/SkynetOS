import { useRef } from 'react';
import type { GestureOsStatus } from '@shared/gesture-os-status.js';
import { figure, apertureRow, gestureShown, gestureView, pinchRows, pushTrace, ringEighths, ringOf, type GestureLamp } from '@shared/gesture-os-words.js';

/**
 * The gesture indicator (docs/13 § Voice, and the rest of the program; docs/11 § Gesture control):
 * one fixed-height row under the control bar, on screen exactly while gesture control is switched
 * on, that answers ONE question at a glance: can a hand in the air move the mouse right now?
 *
 *   ▌ ▣  ENGAGED                                 0.31 ▁▂▃▅▆▇    L  R  CTRL
 *   ▌    the pointer follows your palm
 *
 * The trace is the pinch as a number that moves: thumb to index finger over the last readings,
 * with the two thresholds IN FORCE drawn across it (`status.pinch`): a solid line where contact
 * begins and the button goes down, a broken line where it is let go. So a click that did not
 * happen, or happened early, can be seen rather than guessed at.
 *
 * How it answers, each by more than colour:
 *   - the frame and the accent are the warn LED's amber while a hand CAN take the pointer (the
 *     colour DESK already wears while the computer can be moved), blue while it cannot, the fault
 *     LED's red while it will not until a person does something (stopped, a fault);
 *   - the lamp is a ring when armed, a ring with a core while a hand HAS the pointer, a full block
 *     while a button is held, bars when paused, a cross when stopped, a bar when blocked;
 *   - the word is 22 px, the largest type in the window beside the caption;
 *   - L, R and CTRL light white-hot while the injector reports them held.
 *
 * Everything shown comes from `gestureView` (packages/shared/gesture-os-words.ts): this file draws,
 * it decides nothing. And nothing here moves by itself. There is no transition and no loop: a
 * colour changes on the render the status changes on; the trace gains a column when main sends a
 * reading and stands still when it does not; the ring fills only by a measured dwell. An indicator
 * that animated on its own would be saying something is happening when nothing is.
 *
 * Pixels (docs/02): the lamp and the trace are whole-pixel SVG rects, `crispEdges`, in
 * `currentColor`, sized in whole multiples of `--p`. No canvas, no filter, no fractional size.
 */

/** The lamp is an 11 x 11 bitmap: a one-pixel square ring, and a 7 x 7 core inside it. */
const LAMP = 11;

/** The ring's 40 cells, clockwise from the top centre, so a dwell fills the way a clock hand goes. */
const RING: { x: number; y: number }[] = [];
for (let x = 5; x <= 10; x++) RING.push({ x, y: 0 });
for (let y = 1; y <= 10; y++) RING.push({ x: 10, y });
for (let x = 9; x >= 0; x--) RING.push({ x, y: 10 });
for (let y = 9; y >= 0; y--) RING.push({ x: 0, y });
for (let x = 1; x <= 4; x++) RING.push({ x, y: 0 });

/** The core of each lamp, as rows of the middle 7 x 7. `#` is lit. One shape per meaning. */
const CORES: Record<GestureLamp, readonly string[]> = {
  empty: ['.......', '.......', '.......', '...#...', '.......', '.......', '.......'],
  ring: ['.......', '.......', '.......', '.......', '.......', '.......', '.......'],
  core: ['.......', '.#####.', '.#####.', '.#####.', '.#####.', '.#####.', '.......'],
  press: ['#######', '#######', '#######', '#######', '#######', '#######', '#######'],
  pause: ['.......', '.##.##.', '.##.##.', '.##.##.', '.##.##.', '.##.##.', '.......'],
  cross: ['##...##', '###.###', '.#####.', '..###..', '.#####.', '###.###', '##...##'],
  bar: ['.......', '.......', '#######', '#######', '#######', '.......', '.......'],
  dots: ['.......', '.......', '.......', '#..#..#', '.......', '.......', '.......'],
  bang: ['..###..', '..###..', '..###..', '..###..', '.......', '..###..', '..###..'],
  // The hand wait ("open your hand, close it, open it again"): four fingers and a palm. The ring round
  // it fills only when main reports how far through that motion the hand is; a still hand fills nothing.
  palm: ['#.#.#.#', '#.#.#.#', '#.#.#.#', '#######', '#######', '.#####.', '.......']
};

/** Every lamp shape there is, for the test that holds them apart (test/gesture-panel.test.ts). */
export function lampRows(lamp: GestureLamp): readonly string[] {
  return CORES[lamp];
}

function Lamp({ lamp, eighths }: { lamp: GestureLamp; eighths: number }): React.JSX.Element {
  const lit = Math.max(0, Math.min(RING.length, eighths * 5));
  const cells: React.JSX.Element[] = [];
  CORES[lamp].forEach((row, y) => {
    let start = -1;
    for (let x = 0; x <= row.length; x++) {
      const on = row[x] === '#';
      if (on && start < 0) start = x;
      if (!on && start >= 0) { cells.push(<rect key={`${start},${y}`} x={start + 2} y={y + 2} width={x - start} height={1} />); start = -1; }
    }
  });
  return (
    <svg className={`holo-gest-lamp lamp-${lamp}`} viewBox={`0 0 ${LAMP} ${LAMP}`} shapeRendering="crispEdges" aria-hidden="true">
      <g className="ring">
        <rect x={0} y={0} width={LAMP} height={1} />
        <rect x={0} y={LAMP - 1} width={LAMP} height={1} />
        <rect x={0} y={1} width={1} height={LAMP - 2} />
        <rect x={LAMP - 1} y={1} width={1} height={LAMP - 2} />
      </g>
      {/* The right-click dwell: eighths of the ring, white-hot, in whole steps. Nothing is drawn without a measured dwell. */}
      {lit > 0 ? <g className="dwell">{RING.slice(0, lit).map((c) => <rect key={`${c.x},${c.y}`} x={c.x} y={c.y} width={1} height={1} />)}</g> : null}
      <g className="core">{cells}</g>
    </svg>
  );
}

/** The trace: 48 readings, each two pixels wide, on 18 rows. About five seconds at ten readings a second. */
export const TRACE_COLS = 48;
const TRACE_ROWS = 18;

/** The broken line's dashes: two pixels on, two off, across the trace. Whole pixels, cut here, never a stroked dash. */
const DASHES = Array.from({ length: TRACE_COLS / 2 }, (_, i) => i * 4);

/**
 * A reading at row r is a 2 x 2 block whose lower pixel is `TRACE_ROWS - 1 - r` from the top. A
 * threshold is drawn on that same pixel row, so a reading exactly at the threshold sits ON its line.
 */
const rowY = (row: number): number => TRACE_ROWS - 1 - row;

function Trace({ samples, now, pinch }: { samples: readonly (number | null)[]; now: number | null; pinch: GestureOsStatus['pinch'] }): React.JSX.Element {
  const offset = TRACE_COLS - samples.length;
  // The thresholds in force, from the status. No line is drawn from a default: a calibration moves them.
  const lines = pinchRows(pinch, TRACE_ROWS - 1);
  const about = 'Thumb to index finger, as measured: the top is an open hand, the bottom is fingers together. One column per reading from main; it stands still when no reading arrives.';
  const thresholds = lines && pinch
    ? ` The solid line is contact: the button goes down below ${figure(pinch.on, 2)}. The broken line is release: it comes up above ${figure(pinch.off, 2)}.`
    : ' Main has not said where the pinch thresholds are, so no line is drawn for them.';
  return (
    <div className="holo-gest-trace" title={`${about}${thresholds}`}>
      <span className="holo-gest-aperture" aria-hidden="true">{now === null ? '·' : figure(now, 2)}</span>
      <svg viewBox={`0 0 ${TRACE_COLS * 2} ${TRACE_ROWS}`} shapeRendering="crispEdges" aria-hidden="true">
        {lines ? (
          <>
            <g className="th-off">{DASHES.map((x) => <rect key={x} x={x} y={rowY(lines.off)} width={2} height={1} />)}</g>
            <rect className="th-on" x={0} y={rowY(lines.on)} width={TRACE_COLS * 2} height={1} />
          </>
        ) : null}
        <g className="readings">
          {samples.map((sample, i) => {
            const row = apertureRow(sample, TRACE_ROWS - 1);
            return row === null ? null : <rect key={i} x={(offset + i) * 2} y={rowY(row) - 1} width={2} height={2} />;
          })}
        </g>
      </svg>
    </div>
  );
}

export function GestureIndicator({ status, compact = false }: { status: GestureOsStatus | null; compact?: boolean }): React.JSX.Element | null {
  // One column per status main sends, and only while the machine is running: the guard on the
  // status object itself makes a repeated render add nothing.
  const trace = useRef<{ of: GestureOsStatus | null; samples: (number | null)[] }>({ of: null, samples: [] });
  if (status && trace.current.of !== status) {
    const running = status.phase === 'armed' && status.progress !== null;
    trace.current = { of: status, samples: running ? pushTrace(trace.current.samples, status.progress?.aperture ?? null, TRACE_COLS) : [] };
  }

  if (!status || !gestureShown(status)) return null;
  const view = gestureView(status);
  const running = status.phase === 'armed' && status.progress !== null;
  const aperture = running && typeof status.progress?.aperture === 'number' && Number.isFinite(status.progress.aperture) ? status.progress.aperture : null;

  return (
    <div className={`holo-gest tone-${view.tone} drive-${view.drive}${compact ? ' compact' : ''}`} data-control="gesture-indicator" data-state={view.key} data-drive={view.drive} title={view.sentence}>
      <div className="holo-gest-top">
        {/* The ring: the right-click dwell, or, while main waits for a hand to open, close and open again, how far through that it is. A measured number or nothing. */}
        <Lamp lamp={view.lamp} eighths={ringEighths(ringOf(status))} />
        {/* A word too long for a narrow window has a short form ("OPEN TWICE" for OPEN CLOSE OPEN); the whole of it is still read out below. */}
        <span className="holo-gest-label">{compact ? view.short : view.label}</span>
        <span className="holo-gest-fill" />
        {running && !compact ? <Trace samples={trace.current.samples} now={aperture} pinch={status.pinch} /> : null}
        <span className="holo-gest-held" role="group" aria-label="What the injector is holding down">
          {view.held.map((chip) => (
            <span key={chip.id} className={`holo-gest-chip${chip.held === true ? ' held' : chip.held === null ? ' unknown' : ''}`} title={chip.title} aria-label={chip.title}>{chip.label}</span>
          ))}
        </span>
      </div>
      {/* Paused for a reason he did not give: why and when on the first row, what to do on the second (2026-12-05). */}
      {view.paused ? (
        <div className="holo-gest-detail" data-paused-by={status.pausedBy?.code}>
          <span className="holo-gest-why">{view.paused}</span>
          <span className="holo-gest-do">{view.detail}</span>
        </div>
      ) : (
        <div className="holo-gest-detail">{view.detail}</div>
      )}
      {/* Read out when the state changes, and only then: the sentence is the same for every frame of one state. */}
      <span className="holo-sr" role="status" aria-live="polite">{view.sentence}</span>
    </div>
  );
}
