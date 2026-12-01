/**
 * Main's share of motion-to-intent, measured (docs/13 § The shape of it).
 *
 * The OS control machine runs in main, on main's event loop, beside everything else main does. The
 * time from a socket message arriving to its batch being handed to the injector is therefore
 * measured on every frame and shown; docs/13 allocates it 1 ms, and says that if its 95th percentile
 * passes 4 ms the machine moves to a process of its own. This file is the window that figure is
 * read from: the samples of the last second, and their percentiles.
 *
 * Pure: the caller supplies both clocks.
 */

export interface LatencyWindow {
  /** One sample: when it was taken (ms, any monotonic-enough clock) and how long the thing took (ms). */
  add(atMs: number, tookMs: number): void;
  /** The 50th and 95th percentile of the samples no older than the window, or null when there are none. */
  summary(nowMs: number): { p50: number; p95: number } | null;
  /** How many samples are inside the window as of `nowMs`. */
  count(nowMs: number): number;
  clear(): void;
}

/** Nearest-rank percentile of an ascending array. `q` in 0..1. */
export function percentile(sortedAscending: readonly number[], q: number): number {
  if (!sortedAscending.length) return Number.NaN;
  const rank = Math.ceil(Math.min(1, Math.max(0, q)) * sortedAscending.length);
  return sortedAscending[Math.min(sortedAscending.length - 1, Math.max(0, rank - 1))]!;
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/**
 * A window of `windowMs`. `cap` bounds memory if a caller's clock stops: at 60 frames a second a
 * one-second window holds 60 samples, so 2,048 is never reached honestly.
 */
export function createLatencyWindow(windowMs = 1000, cap = 2048): LatencyWindow {
  let at: number[] = [];
  let took: number[] = [];

  const prune = (nowMs: number): void => {
    let drop = 0;
    while (drop < at.length && nowMs - at[drop]! > windowMs) drop++;
    if (at.length - drop > cap) drop = at.length - cap;
    if (drop > 0) {
      at = at.slice(drop);
      took = took.slice(drop);
    }
  };

  return {
    add(atMs, tookMs) {
      if (!Number.isFinite(atMs) || !Number.isFinite(tookMs) || tookMs < 0) return;
      at.push(atMs);
      took.push(tookMs);
      if (at.length > cap * 2) prune(atMs);
    },
    summary(nowMs) {
      prune(nowMs);
      if (!took.length) return null;
      const sorted = [...took].sort((a, b) => a - b);
      return { p50: round3(percentile(sorted, 0.5)), p95: round3(percentile(sorted, 0.95)) };
    },
    count(nowMs) {
      prune(nowMs);
      return took.length;
    },
    clear() {
      at = [];
      took = [];
    }
  };
}
