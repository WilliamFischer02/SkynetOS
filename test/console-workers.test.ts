import { describe, expect, it } from 'vitest';
import { WORKER_TICK_MS, type AgentWorker } from '../packages/shared/agent-state.js';
import { TYPE_FRAME_MS, WORKER_FRAMES, rectsOf, workerFrame } from '../src/renderer/ui/console/workers.js';

/** The worker bots (2026-12-05): their art keeps the chrome's rules, and their timing follows the hooks. */
describe('the art', () => {
  const frames = [...WORKER_FRAMES.typing, ...WORKER_FRAMES.ticking];

  it('every frame is the same 16 x 11 grid, so a bot never jumps when its frame changes', () => {
    for (const f of frames) {
      expect(f).toHaveLength(11);
      for (const row of f) expect(row).toHaveLength(16);
    }
    for (const row of WORKER_FRAMES.head) expect(row).toHaveLength(5);
  });

  it('uses only the letters that are palette colours, at most six in a frame (docs/02)', () => {
    for (const f of [...frames, WORKER_FRAMES.head]) {
      const letters = new Set(f.join('').replace(/\./g, ''));
      for (const l of letters) expect('cdembko').toContain(l);
      expect(letters.size).toBeLessThanOrEqual(6);
    }
  });

  it('draws every lit pixel once, as whole-pixel runs', () => {
    for (const f of frames) {
      const rects = rectsOf(f);
      const lit = f.join('').replace(/\./g, '').length;
      expect(rects.reduce((n, r) => n + r.w, 0)).toBe(lit);
      for (const r of rects) expect(Number.isInteger(r.x) && Number.isInteger(r.y) && Number.isInteger(r.w)).toBe(true);
    }
  });

  it('the tick is drawn only once the work is done', () => {
    for (const f of WORKER_FRAMES.typing) expect(f.join('')).not.toContain('o');
    expect(WORKER_FRAMES.ticking.at(-1)!.join('')).toContain('o');
  });
});

describe('the timing', () => {
  const worker = (over: Partial<AgentWorker> = {}): AgentWorker => ({ id: 'a-1', type: 'Explore', label: 'x', since: 1000, doneAt: null, ...over });

  it('types, frame after frame, while its subagent works', () => {
    const seen = new Set<number>();
    for (let t = 1000; t < 1000 + TYPE_FRAME_MS * 6; t += TYPE_FRAME_MS) {
      const f = workerFrame(worker(), t)!;
      expect(f.kind).toBe('typing');
      seen.add(f.index);
    }
    expect(seen.size).toBe(WORKER_FRAMES.typing.length);
  });

  it('ticks in two strokes when it stops, holds the tick, then is gone', () => {
    const done = worker({ doneAt: 5000 });
    expect(workerFrame(done, 5000)).toEqual({ kind: 'ticking', index: 0 });
    expect(workerFrame(done, 5600)).toEqual({ kind: 'ticking', index: 1 });
    expect(workerFrame(done, 5000 + WORKER_TICK_MS - 1)?.kind).toBe('ticking');
    expect(workerFrame(done, 5000 + WORKER_TICK_MS)).toBeNull();
  });

  it('two bots started together do not type in step', () => {
    const a = workerFrame(worker({ id: 'agent-aaaa' }), 1000)!.index;
    const others = ['agent-bbbb', 'agent-cccc', 'agent-dddd', 'agent-eeee'].map((id) => workerFrame(worker({ id }), 1000)!.index);
    expect(others.some((i) => i !== a)).toBe(true);
  });
});
