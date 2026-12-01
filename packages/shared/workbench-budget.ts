/**
 * The Workbench's frame budget (docs/14-WORKBENCH.md § The frame budget): the table, as numbers a
 * test and a readout can hold a frame to. Pure.
 *
 * The target is the wave-2 brief's: 60 frames a second with at least 8 ms of headroom, so a whole
 * frame (simulation, every pass) may take 16.67 - 8 = 8.67 ms. The per-pass lines are that total
 * shared out, each several times what was measured on this desk's RTX 5070 on 2026-11-30 (docs/14
 * has the measured table): they are there so that a change that makes ONE pass ten times dearer is
 * named, instead of hiding inside a total that still passes.
 */

export interface BudgetPasses {
  sim: number;
  intensity: number;
  post: number;
  upscale: number;
  overlay: number;
  total: number;
}

export const WB_BUDGET = Object.freeze({
  frameMs: 1000 / 60,
  headroomMs: 8,
  /** What a frame may take, everything included. */
  totalMs: 1000 / 60 - 8,
  /** Each line's share of it, ms. They sum to the total. */
  simMs: 0.5,
  intensityMs: 4,
  postMs: 1.5,
  upscaleMs: 1,
  overlayMs: 1.67
});

export interface BudgetVerdict {
  ok: boolean;
  /** The lines over their share, by name, worst first. Empty when ok. */
  over: { pass: keyof BudgetPasses; ms: number; budget: number }[];
}

/** A frame against the table. Over on any line is not ok. */
export function checkBudget(p: BudgetPasses): BudgetVerdict {
  const lines: [keyof BudgetPasses, number][] = [
    ['sim', WB_BUDGET.simMs], ['intensity', WB_BUDGET.intensityMs], ['post', WB_BUDGET.postMs], ['upscale', WB_BUDGET.upscaleMs],
    ['overlay', WB_BUDGET.overlayMs], ['total', WB_BUDGET.totalMs]
  ];
  const over = lines
    .filter(([pass, budget]) => Number.isFinite(p[pass]) && p[pass] > budget)
    .map(([pass, budget]) => ({ pass, ms: p[pass], budget }))
    .sort((a, b) => b.ms / b.budget - a.ms / a.budget);
  return { ok: over.length === 0, over };
}

const f = (ms: number): string => (Number.isFinite(ms) ? ms.toFixed(1) : '?');

/** One line for the readout: `FRAME 0.7 MS OF 8.7 · SIM 0.0 · LIGHT 0.6 · DITHER 0.0 · BLOCKS 0.0 · ICONS 0.0`. */
export function budgetLine(p: BudgetPasses): string {
  return `FRAME ${f(p.total)} MS OF ${f(WB_BUDGET.totalMs)} · SIM ${f(p.sim)} · LIGHT ${f(p.intensity)} · DITHER ${f(p.post)} · BLOCKS ${f(p.upscale)} · ICONS ${f(p.overlay)}`;
}
