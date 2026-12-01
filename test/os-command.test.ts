/**
 * Virtual-desktop pixels to SendInput's 0..65535 and back, on a desk shaped like William's.
 *
 * docs/13-GESTURE.md, acceptance: "the cursor reaches all four corners of all three displays within
 * one pixel." The machine commands a pixel; the injector turns it into a 16-bit fraction of the whole
 * virtual desktop (`MOUSEEVENTF_VIRTUALDESK`); Windows turns that back into a pixel. If the two
 * conversions in os-command.ts do not agree to the pixel, the cursor lands beside what was aimed at,
 * and on a desktop with a portrait panel LEFT of the primary every x below zero is where a sign
 * error would hide.
 *
 * The layout is the one read off this desk on 2026-11-20: two 1920 x 1080 panels and one portrait
 * 720 x 1280, the portrait placed left of the primary and a little higher, so the virtual desktop
 * starts at a negative x AND a negative y and has holes above and below the landscape panels.
 */

import { describe, expect, it } from 'vitest';
import { fromAbsolute, toAbsolute, type DisplayRect, type VirtualDesktop } from '@shared/os-command.js';

const PRIMARY: DisplayRect = { x: 0, y: 0, width: 1920, height: 1080, primary: true };
const RIGHT: DisplayRect = { x: 1920, y: 0, width: 1920, height: 1080, primary: false };
const PORTRAIT: DisplayRect = { x: -720, y: -100, width: 720, height: 1280, primary: false };

const DESK: VirtualDesktop = { x: -720, y: -100, width: 720 + 1920 + 1920, height: 1280, displays: [PORTRAIT, PRIMARY, RIGHT] };

const roundTrip = (x: number, y: number, desktop: VirtualDesktop = DESK): { x: number; y: number } => {
  const { nx, ny } = toAbsolute(x, y, desktop);
  return fromAbsolute(nx, ny, desktop);
};

const corners = (d: DisplayRect): [number, number][] => [
  [d.x, d.y],
  [d.x + d.width - 1, d.y],
  [d.x, d.y + d.height - 1],
  [d.x + d.width - 1, d.y + d.height - 1]
];

describe('toAbsolute and fromAbsolute, three displays with a portrait panel left of the primary', () => {
  it('the layout is the one the test claims: a negative origin, and the bounding box of the three', () => {
    expect(DESK.x).toBeLessThan(0);
    expect(DESK.y).toBeLessThan(0);
    for (const d of DESK.displays) {
      expect(d.x).toBeGreaterThanOrEqual(DESK.x);
      expect(d.y).toBeGreaterThanOrEqual(DESK.y);
      expect(d.x + d.width).toBeLessThanOrEqual(DESK.x + DESK.width);
      expect(d.y + d.height).toBeLessThanOrEqual(DESK.y + DESK.height);
    }
  });

  it('reaches all four corners of all three displays within one pixel', () => {
    for (const display of DESK.displays) {
      for (const [x, y] of corners(display)) {
        const back = roundTrip(x, y);
        expect(Math.abs(back.x - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(back.y - y)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('round-trips EVERY column and EVERY row of the virtual desktop within one pixel', () => {
    let worstX = 0;
    let worstY = 0;
    for (let x = DESK.x; x < DESK.x + DESK.width; x++) worstX = Math.max(worstX, Math.abs(roundTrip(x, 0).x - x));
    for (let y = DESK.y; y < DESK.y + DESK.height; y++) worstY = Math.max(worstY, Math.abs(roundTrip(0, y).y - y));
    expect(worstX).toBeLessThanOrEqual(1);
    expect(worstY).toBeLessThanOrEqual(1);
    // Measured, and worth pinning: at 4,560 x 1,280 the 16-bit range is finer than a pixel on both
    // axes (14 steps a pixel across, 51 down), so the round trip is exact, not merely within one.
    expect(worstX).toBe(0);
    expect(worstY).toBe(0);
  });

  it('maps the corners of the virtual desktop to the ends of the 16-bit range', () => {
    expect(toAbsolute(DESK.x, DESK.y, DESK)).toEqual({ nx: 0, ny: 0 });
    expect(toAbsolute(DESK.x + DESK.width - 1, DESK.y + DESK.height - 1, DESK)).toEqual({ nx: 65535, ny: 65535 });
  });

  it('puts the primary origin where it is, not at zero: the portrait panel is to its left', () => {
    const { nx, ny } = toAbsolute(0, 0, DESK);
    expect(nx).toBe(Math.round((720 * 65535) / (DESK.width - 1)));
    expect(ny).toBe(Math.round((100 * 65535) / (DESK.height - 1)));
    expect(nx).toBeGreaterThan(0);
    expect(fromAbsolute(nx, ny, DESK)).toEqual({ x: 0, y: 0 });
  });

  it('keeps the seam between the portrait panel and the primary: x = -1 and x = 0 stay distinct pixels', () => {
    expect(roundTrip(-1, 500).x).toBe(-1);
    expect(roundTrip(0, 500).x).toBe(0);
    expect(toAbsolute(-1, 500, DESK).nx).toBeLessThan(toAbsolute(0, 500, DESK).nx);
  });

  it('clamps a pixel outside the virtual desktop into the range, never past it', () => {
    expect(toAbsolute(-5000, -5000, DESK)).toEqual({ nx: 0, ny: 0 });
    expect(toAbsolute(50_000, 50_000, DESK)).toEqual({ nx: 65535, ny: 65535 });
  });

  it('is monotonic: a pixel further right never maps to a smaller fraction', () => {
    let previous = -1;
    for (let x = DESK.x; x < DESK.x + DESK.width; x++) {
      const { nx } = toAbsolute(x, 0, DESK);
      expect(nx).toBeGreaterThan(previous);
      previous = nx;
    }
  });

  it('round-trips the same desk with the portrait panel on the right instead, and a single display', () => {
    const mirrored: VirtualDesktop = {
      x: 0, y: -200, width: 1920 + 1920 + 720, height: 1280,
      displays: [PRIMARY, RIGHT, { x: 3840, y: -200, width: 720, height: 1280, primary: false }]
    };
    for (const display of mirrored.displays) {
      for (const [x, y] of corners(display)) expect(roundTrip(x, y, mirrored)).toEqual({ x, y });
    }
    const single: VirtualDesktop = { x: 0, y: 0, width: 1920, height: 1080, displays: [PRIMARY] };
    for (const [x, y] of corners(PRIMARY)) expect(roundTrip(x, y, single)).toEqual({ x, y });
  });

  it('does not divide by zero on a degenerate desktop', () => {
    const none = { x: 0, y: 0, width: 0, height: 0 };
    const { nx, ny } = toAbsolute(0, 0, none);
    expect(Number.isFinite(nx)).toBe(true);
    expect(Number.isFinite(ny)).toBe(true);
    expect(fromAbsolute(nx, ny, none)).toEqual({ x: 0, y: 0 });
  });
});

describe("toAbsolute and fromAbsolute on William's desk as measured, 2026-11-29", () => {
  // Virtual desktop x = -2640, y = 0, 4560 x 1433: the primary at the origin, a second 1920 x 1080 to its
  // left and 82 px lower, and the 720 x 1280 portrait panel left of that again and lower still.
  const MEASURED: VirtualDesktop = {
    x: -2640, y: 0, width: 4560, height: 1433,
    displays: [
      { x: -2640, y: 153, width: 720, height: 1280, primary: false },
      { x: -1920, y: 82, width: 1920, height: 1080, primary: false },
      { x: 0, y: 0, width: 1920, height: 1080, primary: true }
    ]
  };

  it('reaches all four corners of all three displays within one pixel (measured: exactly)', () => {
    for (const display of MEASURED.displays) {
      for (const [x, y] of corners(display)) {
        const back = roundTrip(x, y, MEASURED);
        expect(Math.abs(back.x - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(back.y - y)).toBeLessThanOrEqual(1);
        expect(back).toEqual({ x, y });
      }
    }
  });

  it('round-trips every pixel column and every pixel row of the desktop exactly', () => {
    for (let x = MEASURED.x; x < MEASURED.x + MEASURED.width; x++) expect(roundTrip(x, 500, MEASURED).x).toBe(x);
    for (let y = MEASURED.y; y < MEASURED.y + MEASURED.height; y++) expect(roundTrip(-2000, y, MEASURED).y).toBe(y);
  });

  it('puts the primary origin 2640 px into the range, and the far corners at its ends', () => {
    expect(toAbsolute(0, 0, MEASURED)).toEqual({ nx: Math.round((2640 * 65535) / 4559), ny: 0 });
    expect(toAbsolute(-2640, 0, MEASURED)).toEqual({ nx: 0, ny: 0 });
    expect(toAbsolute(1919, 1432, MEASURED)).toEqual({ nx: 65535, ny: 65535 });
    expect(fromAbsolute(toAbsolute(-1920, 82, MEASURED).nx, toAbsolute(-1920, 82, MEASURED).ny, MEASURED)).toEqual({ x: -1920, y: 82 });
  });
});
