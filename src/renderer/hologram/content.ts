import type { FolderContent, HoloContent, HoloKind, PaperContent, TerminalContent, TerminalOp } from '@shared/holo-scene.js';
import { mediaKindOf, mediaLabel, type HoloMedia } from '@shared/holo-content.js';
import { GLOBE_R } from './gl.js';

/**
 * What is drawn inside the globe when an item is at the centre: a tall sheet of paper for a
 * document, a small terminal being typed for code, a grid for a folder. Each is painted on a
 * 2D canvas at a fixed logical size and uploaded as a texture; scene.ts scales it by a whole
 * number so the text stays crisp.
 *
 * William, 2026-09-26: "set up a cache or render optimization system so the render can be
 * real-time"; "rove between changes at a slight delay that allows it to do less adding and
 * removing of characters". So: the paper is painted one visible window at a time and cached by
 * (content, scroll line); the terminal player applies at most `TYPE_BUDGET` characters a frame,
 * and when it falls more than a few ops behind it jumps the backlog and types only the latest.
 */

export const CONTENT_W = 192;
export const PAPER_H = 256;
export const PANEL_H = 144;
export const LINE_H = 13;
const FONT = '11px "Departure Mono", ui-monospace, monospace';
const INK = '#48c8f0';
const BRIGHT = '#b8f4ff';
const DIM = '#12466e';
const PAPER_BG = '#0b1e36';
const TERM_BG = '#04090f';
export const TYPE_BUDGET = 20;
export const ROVE_BEHIND_OPS = 3;
export const PAPER_LINES_PER_S = 1.5;

export function hashText(parts: readonly string[]): string {
  let h = 2166136261;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      h ^= part.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 0x9e3779b9;
  }
  return (h >>> 0).toString(16);
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function frame(ctx: CanvasRenderingContext2D, w: number, h: number, title: string, bg: string): void {
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = DIM;
  ctx.fillRect(0, 0, w, LINE_H + 1);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.fillStyle = BRIGHT;
  ctx.fillText(clip(ctx, title.toUpperCase(), w - 8), 4, 1);
}

function clip(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t + '…';
}

export const KIND_GLYPH: Record<HoloKind, string> = { doc: 'D', code: 'C', model: 'M', folder: 'F', exe: 'X', image: 'I', other: '·', video: 'V' };

/* ────────────────────────── paper ────────────────────────── */

export interface PaperView { canvas: HTMLCanvasElement; key: string }

/** The visible window of a document at `scrollLine` (fractional; painted at whole lines). */
export function paintPaper(content: PaperContent, scrollLine: number, cache: Map<string, PaperView>): PaperView {
  const top = Math.max(0, Math.floor(scrollLine));
  const lines = hashText(content.lines);
  const key = `${lines}:${top}`;
  const hit = cache.get(key);
  if (hit) { remember(`paper:${lines}`, hit.canvas); return hit; }
  const canvas = makeCanvas(CONTENT_W, PAPER_H);
  const ctx = canvas.getContext('2d')!;
  frame(ctx, CONTENT_W, PAPER_H, content.title, PAPER_BG);
  ctx.fillStyle = INK;
  const rows = Math.floor((PAPER_H - LINE_H - 6) / LINE_H);
  for (let r = 0; r < rows; r++) {
    const line = content.lines[top + r];
    if (line === undefined) break;
    ctx.fillText(clip(ctx, line, CONTENT_W - 8), 4, LINE_H + 3 + r * LINE_H);
  }
  // A scroll thumb on the right edge, so the length of the document reads.
  if (content.lines.length > rows) {
    const trackH = PAPER_H - LINE_H - 4;
    const thumbH = Math.max(6, Math.round((rows / content.lines.length) * trackH));
    const thumbY = LINE_H + 2 + Math.round((top / content.lines.length) * trackH);
    ctx.fillStyle = DIM;
    ctx.fillRect(CONTENT_W - 3, LINE_H + 2, 2, trackH);
    ctx.fillStyle = BRIGHT;
    ctx.fillRect(CONTENT_W - 3, thumbY, 2, thumbH);
  }
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
  const view = { canvas, key };
  cache.set(key, view);
  remember(`paper:${lines}`, canvas);
  return view;
}

/* ────────────────────────── terminal ────────────────────────── */

/**
 * Plays a terminal's ops by wall clock, a budget of characters a frame, jumping the backlog when
 * it is far behind. `update` returns true when the canvas changed and needs re-uploading.
 */
export class TerminalPlayer {
  readonly canvas = makeCanvas(CONTENT_W, PANEL_H);
  private readonly ctx = this.canvas.getContext('2d')!;
  private lines: string[];
  private next = 0;
  /** Characters of `ops[next]` already applied. */
  private typed = 0;
  private cursorLine = 0;
  private dirty = true;
  private blink = 0;

  /** The content's identity, `contentKey` without its `term:`: hashed once, not on every frame. */
  readonly key: string;

  constructor(private readonly content: TerminalContent) {
    this.lines = [...content.lines];
    this.key = hashText([content.title, ...content.lines, String(content.ops.length)]);
    this.paint();
  }

  update(elapsedMs: number, now: number): boolean {
    const ops = this.content.ops;
    let budget = TYPE_BUDGET;
    while (this.next < ops.length && ops[this.next]!.at <= elapsedMs && budget > 0) {
      const op = ops[this.next]!;
      // Behind by several ops: land this one whole. Only the newest is worth watching typed.
      const behind = this.next + ROVE_BEHIND_OPS < ops.length && ops[this.next + ROVE_BEHIND_OPS]!.at <= elapsedMs;
      budget = this.apply(op, behind ? Number.POSITIVE_INFINITY : budget);
      if (this.typed >= op.text.length || op.kind === 'delete') { this.next++; this.typed = 0; }
      this.dirty = true;
    }
    const blink = Math.floor(now / 500) & 1;
    if (blink !== this.blink) { this.blink = blink; this.dirty = true; }
    if (!this.dirty) return false;
    this.paint();
    this.dirty = false;
    return true;
  }

  /** Apply up to `budget` characters of `op`; returns what is left of the budget. */
  private apply(op: TerminalOp, budget: number): number {
    const line = Math.max(0, Math.min(this.lines.length, op.line));
    this.cursorLine = line;
    if (op.kind === 'delete') {
      if (line < this.lines.length) this.lines.splice(line, 1);
      return budget - 1;
    }
    if (this.typed === 0) {
      if (op.kind === 'insert') this.lines.splice(line, 0, '');
      else this.lines[line] = '';
    }
    const take = Math.min(op.text.length - this.typed, budget);
    this.lines[line] = (this.lines[line] ?? '') + op.text.slice(this.typed, this.typed + take);
    this.typed += take;
    return budget - take;
  }

  private paint(): void {
    const ctx = this.ctx;
    frame(ctx, CONTENT_W, PANEL_H, `${this.content.title}${this.content.language ? ` · ${this.content.language}` : ''}`, TERM_BG);
    const rows = Math.floor((PANEL_H - LINE_H - 6) / LINE_H);
    // Keep the cursor's line in view: show the window ending at or after it.
    const first = Math.max(0, Math.min(this.lines.length - rows, this.cursorLine - rows + 2));
    ctx.fillStyle = INK;
    for (let r = 0; r < rows; r++) {
      const idx = first + r;
      const text = this.lines[idx];
      if (text === undefined) break;
      const y = LINE_H + 3 + r * LINE_H;
      ctx.fillStyle = idx === this.cursorLine ? BRIGHT : INK;
      const shown = clip(ctx, text, CONTENT_W - 12);
      ctx.fillText(shown, 4, y);
      if (idx === this.cursorLine && this.blink === 0 && this.next < this.content.ops.length) {
        const x = 4 + ctx.measureText(shown).width + 1;
        ctx.fillRect(Math.min(x, CONTENT_W - 8), y, 6, LINE_H - 2);
      }
    }
    remember(`term:${this.key}`, this.canvas);
  }
}

/* ────────────────────────── folder, none ────────────────────────── */

export function paintFolder(content: FolderContent): HTMLCanvasElement {
  const canvas = makeCanvas(CONTENT_W, PANEL_H);
  const ctx = canvas.getContext('2d')!;
  frame(ctx, CONTENT_W, PANEL_H, content.title, TERM_BG);
  const cols = 2;
  const cellW = Math.floor((CONTENT_W - 8) / cols);
  const rows = Math.floor((PANEL_H - LINE_H - 6) / LINE_H);
  const shown = content.entries.slice(0, cols * rows);
  shown.forEach((entry, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = 4 + c * cellW;
    const y = LINE_H + 3 + r * LINE_H;
    ctx.fillStyle = entry.kind === 'folder' ? BRIGHT : INK;
    ctx.fillText(KIND_GLYPH[entry.kind], x, y);
    ctx.fillStyle = INK;
    ctx.fillText(clip(ctx, entry.name, cellW - 14), x + 10, y);
  });
  if (content.entries.length > shown.length) {
    ctx.fillStyle = DIM;
    ctx.fillText(`+${content.entries.length - shown.length}`, CONTENT_W - 28, PANEL_H - LINE_H - 1);
  }
  return remember(contentKey(content), canvas);
}

/**
 * A panel with nothing to read: the kind's glyph, or for an image, a video or a model (2026-11-11)
 * a still of the window it opens in, which stays once its brief hologram (actions.ts) dissolves.
 */
export function paintNone(title: string, kind: HoloKind): HTMLCanvasElement {
  const canvas = makeCanvas(CONTENT_W, PANEL_H);
  const ctx = canvas.getContext('2d')!;
  frame(ctx, CONTENT_W, PANEL_H, title, TERM_BG);
  const media = mediaKindOf({ kind, name: title });
  if (media) {
    paintMedia(ctx, media, title);
  } else {
    ctx.font = '44px "Departure Mono", ui-monospace, monospace';
    ctx.fillStyle = DIM;
    ctx.fillText(KIND_GLYPH[kind], CONTENT_W / 2 - 14, PANEL_H / 2 - 16);
  }
  return remember(contentKey({ type: 'none', title }), canvas);
}

/** A 16x16 glyph for an item with no icon of its own. */
export function paintGlyph(kind: HoloKind): HTMLCanvasElement {
  const canvas = makeCanvas(16, 16);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = DIM;
  ctx.fillRect(0, 0, 16, 16);
  ctx.strokeStyle = INK;
  ctx.strokeRect(0.5, 0.5, 15, 15);
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.fillStyle = BRIGHT;
  ctx.fillText(KIND_GLYPH[kind], 5, 2);
  return canvas;
}

/** A small text plate (the queue count). */
export function paintPlate(text: string): HTMLCanvasElement {
  const w = Math.max(16, text.length * 7 + 8);
  const canvas = makeCanvas(w, LINE_H + 2);
  const ctx = canvas.getContext('2d')!;
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.fillStyle = INK;
  ctx.fillText(text, 4, 1);
  return canvas;
}

export function contentKey(content: HoloContent): string {
  switch (content.type) {
    case 'paper': return `paper:${hashText(content.lines)}`;
    case 'terminal': return `term:${hashText([content.title, ...content.lines, String(content.ops.length)])}`;
    case 'wire': return `wire:${content.title}:${content.verts.length}:${content.edges.length}`;
    case 'folder': return `folder:${content.title}:${content.entries.length}`;
    case 'none': return `none:${content.title}`;
  }
}

/* ────────────────────────── media stills (2026-11-11) ────────────────────────── */

function tri(ctx: CanvasRenderingContext2D, fill: string, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(cx, cy);
  ctx.closePath();
  ctx.fill();
}

/**
 * The window an image, a video or a model opens in, drawn from its name alone: a picture card with
 * scanlines, a strip of frames with a play line, a turning cube's wireframe. Nothing is decoded and
 * no byte of the file is read; the label is the name's own extension.
 */
function paintMedia(ctx: CanvasRenderingContext2D, media: HoloMedia, title: string): void {
  const x0 = 12;
  const y0 = LINE_H + 8;
  const w = CONTENT_W - 24;
  const h = PANEL_H - LINE_H - 32;
  if (media === 'image') {
    ctx.fillStyle = PAPER_BG;
    ctx.fillRect(x0, y0, w, h);
    ctx.fillStyle = BRIGHT;
    ctx.beginPath();
    ctx.arc(x0 + w - 32, y0 + 24, 10, 0, Math.PI * 2);
    ctx.fill();
    tri(ctx, DIM, x0 + 6, y0 + h - 1, x0 + 58, y0 + 30, x0 + 110, y0 + h - 1);
    tri(ctx, INK, x0 + 64, y0 + h - 1, x0 + 112, y0 + 46, x0 + w - 2, y0 + h - 1);
    ctx.fillStyle = TERM_BG;
    for (let y = y0 + 2; y < y0 + h - 1; y += 3) ctx.fillRect(x0 + 1, y, w - 2, 1);
    ctx.strokeStyle = INK;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
  } else if (media === 'video') {
    const band = Math.round(h * 0.72);
    const by = y0 + Math.round((h - band) / 2);
    ctx.fillStyle = DIM;
    ctx.fillRect(x0, by, w, band);
    ctx.fillStyle = TERM_BG;
    for (let x = x0 + 3; x < x0 + w - 4; x += 9) { ctx.fillRect(x, by + 2, 4, 3); ctx.fillRect(x, by + band - 5, 4, 3); }
    const frames = 4;
    const gap = 4;
    const fw = Math.floor((w - gap * (frames + 1)) / frames);
    const fh = band - 14;
    for (let f = 0; f < frames; f++) {
      const fx = x0 + gap + f * (fw + gap);
      ctx.fillStyle = PAPER_BG;
      ctx.fillRect(fx, by + 7, fw, fh);
      ctx.strokeStyle = INK;
      ctx.strokeRect(fx + 0.5, by + 7.5, fw - 1, fh - 1);
    }
    const px = x0 + gap + (fw + gap) + Math.round(fw / 2) - 5;
    const py = by + 7 + Math.round(fh / 2);
    tri(ctx, BRIGHT, px, py - 7, px, py + 7, px + 11, py);
    ctx.fillStyle = BRIGHT;
    ctx.fillRect(x0 + Math.round(w * 0.62), y0, 1, h);
  } else {
    const cx = CONTENT_W / 2;
    const cy = y0 + h / 2 + 2;
    const s = 22;
    const at = (v: readonly [number, number, number]): [number, number] => [
      Math.round(cx + (v[0] - v[2]) * s * 0.87) + 0.5,
      Math.round(cy + (v[0] + v[2]) * s * 0.5 - v[1] * s) + 0.5
    ];
    const corners: [number, number, number][] = [];
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push([x, y, z]);
    for (let a = 0; a < corners.length; a++) {
      for (let b = a + 1; b < corners.length; b++) {
        const p = corners[a]!;
        const q = corners[b]!;
        if (Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + Math.abs(p[2] - q[2]) !== 2) continue;
        const front = p[0] + p[2] >= 0 && q[0] + q[2] >= 0 && p[1] + q[1] >= 0;
        const from = at(p);
        const to = at(q);
        ctx.strokeStyle = front ? BRIGHT : INK;
        ctx.beginPath();
        ctx.moveTo(from[0], from[1]);
        ctx.lineTo(to[0], to[1]);
        ctx.stroke();
      }
    }
  }
  ctx.fillStyle = INK;
  ctx.fillText(clip(ctx, mediaLabel(media, title), CONTENT_W - 8), 4, PANEL_H - LINE_H - 2);
}

/* ────────────────────────── the panel on screen, and its transitions (2026-11-11) ────────────────────────── */

/*
 * William, 2026-11-11: the centre "should ease in and out instead of popping, and a new focus should
 * cross-fade through the old one rather than flashing". scene.ts opens a panel with a 250 ms scale
 * once its icon has landed and drops it the moment the focus moves on. The action layer (actions.ts)
 * answers both ends over the canvas: the panel that was showing is copied as it last looked
 * (`lastPanelFor`), eases down to a ghost, HOLDS there while the next item travels in, and dissolves
 * as the next panel opens under it; the arriving panel gets corner brackets and one scan. Scale and
 * opacity only, nearest-neighbour, whole device pixels at rest: no blur and no filter.
 */

let lastPanel: { key: string; canvas: HTMLCanvasElement; since: number } | null = null;

/**
 * scene.ts paints a panel only once it has begun to open, so the first paint of a new key is the
 * moment it opens: the layer starts the arriving panel's brackets, and dissolves the old ghost, then.
 */
function remember(key: string, canvas: HTMLCanvasElement): HTMLCanvasElement {
  if (lastPanel && lastPanel.key === key) lastPanel.canvas = canvas;
  else lastPanel = { key, canvas, since: typeof performance !== 'undefined' ? performance.now() : Date.now() };
  return canvas;
}

/** When the panel for `key` was first painted, i.e. began to open; null if it is not the panel on screen. */
export function panelOpenedAt(key: string): number | null {
  return lastPanel && lastPanel.key === key ? lastPanel.since : null;
}

/**
 * The canvas the centre panel last painted, if it is the panel for `key` (a `contentKey`); null when
 * that panel was never painted, because the focus moved on before it opened.
 */
export function lastPanelFor(key: string): HTMLCanvasElement | null {
  return lastPanel && lastPanel.key === key ? lastPanel.canvas : null;
}

export interface PanelRect { x: number; y: number; w: number; h: number; scale: number }

/** NDC height scene.ts lifts the panel by (`drawSprite(panel.texture, 0, 0.02, …)`). */
export const PANEL_LIFT = 0.02;
/** scene.ts fits the panel to 1.3 globe radii, and the wireframe to 0.45 of the globe's scale. */
export const PANEL_FIT = 1.3;
export const WIRE_FIT = 0.45;

/**
 * Where scene.ts draws the centre, fully open, on a canvas of `width` × `height` device pixels: a
 * whole multiple of the panel's size, centred a hair above the middle; for a wireframe, the square
 * its turning cube stays inside. Mirrors `SceneLayer.draw`; scene.ts may take it from here.
 */
export function panelRect(width: number, height: number, type: HoloContent['type']): PanelRect {
  const radius = GLOBE_R * Math.min(width, height) * 0.5;
  const cx = width / 2;
  if (type === 'wire') {
    const side = Math.max(8, Math.round(2 * radius * WIRE_FIT * 0.87));
    return { x: Math.round(cx - side / 2), y: Math.round(height / 2 - side / 2), w: side, h: side, scale: 1 };
  }
  const cy = (height / 2) * (1 - PANEL_LIFT);
  const scale = Math.max(1, Math.floor((radius * PANEL_FIT) / CONTENT_W));
  const w = CONTENT_W * scale;
  const h = (type === 'paper' ? PAPER_H : PANEL_H) * scale;
  return { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), w, h, scale };
}

/** The old panel's ease down to a ghost; the ghost's opacity while it holds; its dissolve; to nothing. */
export const CENTRE_OUT_MS = 280;
export const CENTRE_GHOST_ALPHA = 0.35;
export const CENTRE_DISSOLVE_MS = 320;
export const CENTRE_EMPTY_MS = 300;
/** The arriving panel's brackets and scan. */
export const MATERIALISE_MS = 340;

export interface PanelPose { alpha: number; scale: number }

const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));
export const easeOut = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
export const easeIn = (t: number): number => Math.pow(clamp01(t), 3);
export const easeInOut = (t: number): number => {
  const k = clamp01(t);
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
};

/**
 * The panel that was showing, `t` ms after the focus moved on. With a next item (its panel starts
 * to open at `opensAt` ms) it eases down to a ghost, holds, and dissolves as the new one opens;
 * with nothing next it eases out. Null once it is gone.
 */
export function ghostPose(t: number, opensAt: number | null): PanelPose | null {
  if (t <= 0) return { alpha: 1, scale: 1 };
  if (opensAt === null) {
    if (t >= CENTRE_EMPTY_MS) return null;
    const e = easeIn(t / CENTRE_EMPTY_MS);
    return { alpha: 1 - e, scale: 1 - 0.06 * e };
  }
  if (t < CENTRE_OUT_MS) {
    const e = easeOut(t / CENTRE_OUT_MS);
    return { alpha: 1 - (1 - CENTRE_GHOST_ALPHA) * e, scale: 1 - 0.04 * e };
  }
  const dissolveAt = Math.max(CENTRE_OUT_MS, opensAt);
  if (t < dissolveAt) return { alpha: CENTRE_GHOST_ALPHA, scale: 0.96 };
  const k = (t - dissolveAt) / CENTRE_DISSOLVE_MS;
  if (k >= 1) return null;
  const e = easeInOut(k);
  return { alpha: CENTRE_GHOST_ALPHA * (1 - e), scale: 0.96 - 0.04 * e };
}

/**
 * The arriving panel, `t` ms after it starts to open: corner brackets that close in from `spread`
 * (a fraction of the panel's size) to its edge, brightening then fading, and one scan line at `scan`
 * (0 top, 1 bottom). Null outside the window.
 */
export function materialisePose(t: number): { alpha: number; spread: number; scan: number } | null {
  if (t < 0 || t >= MATERIALISE_MS) return null;
  const k = t / MATERIALISE_MS;
  const alpha = k < 0.25 ? k / 0.25 : 1 - easeIn((k - 0.25) / 0.75);
  return { alpha, spread: 0.08 * (1 - easeOut(k / 0.6)), scan: easeInOut(k) };
}

/** A scale for `px` pixels that lands on a whole number of them, so a transform never ends between two. */
export function snapScale(px: number, scale: number): number {
  if (px <= 0) return scale;
  return Math.max(1, Math.round(px * scale)) / px;
}
