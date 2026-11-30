import type { DesktopState } from '@shared/desktop.js';
import { mediaKindOf, mediaLabel, type HoloCarousel, type HoloCarouselEntry, type HoloMedia } from '@shared/holo-content.js';
import type { HoloContent, HoloFocus, HoloScene } from '@shared/holo-scene.js';
import { stepLabel } from '@shared/turn.js';
import { CENTRE_OUT_MS, contentKey, easeIn, easeInOut, easeOut, ghostPose, lastPanelFor, materialisePose, panelOpenedAt, panelRect, snapScale, type PanelRect } from './content.js';

/**
 * The hologram acting out what JARVIS is doing (William, 2026-11-11: "cinematic, game-like
 * animations … a holographic representation of itself doing work"). A DOM layer over the globe's
 * canvas, on the same square, driven only by events main already pushes:
 *
 *   - `desktop:state` for a `launch` or `focus` step that carries a `carousel`: the Start Menu strip
 *     spins, decelerates, stops on the program, enlarges it, and dissolves when the step is over;
 *   - `desktop:state` for a `keys {text}` step: the text eases into a holographic box character by
 *     character at the helper's own pace from the step's start, with a caret and a faint scan;
 *   - `hologram:scene` with an image, a video or a model at the centre: a brief hologram of the
 *     window it opens in (a planar card with scanlines and parallax, a strip of frames with a play
 *     line, an orbiting highlight round the wireframe), from its name, icon and counts only;
 *   - `hologram:scene` moving the focus on: the panel that was showing eases down to a ghost, holds,
 *     and dissolves through to the next, which arrives with corner brackets and one scan
 *     (content.ts § the panel on screen).
 *
 * Pure timing first (test/holo-actions.test.ts), then the layer. The layer asks for animation frames
 * only while something plays, so at rest it costs nothing; every moving value is rounded to whole
 * device pixels; there is no blur and no CSS filter. It reads nothing from disk: icons arrive as data
 * URLs inside the events, and no media byte is ever loaded.
 */

/* ────────────────────────── shared timing ────────────────────────── */

/** scene.ts's TRAVEL_IN_MS and PANEL_OPEN_MS: an item's icon flies in, then its panel opens. Held equal by the test. */
export const CENTRE_TRAVEL_MS = 520;
export const CENTRE_OPEN_MS = 250;
/** scene.ts's REACH_MS: the tendril reaches for an item before pulling it in. Held equal by the test. */
export const CENTRE_REACH_MS = 300;
/** The longest an arrival may take (the globe turns the pin round first); past this it is taken as open. */
export const CENTRE_ARRIVE_MAX_MS = 2400;
/** Every cue's dissolve. */
export const CUE_OUT_MS = 320;

/** The step began this long ago by the wall clock (main's `startedAt`), as a time on the page's own clock. */
export function localStart(startedAt: number | undefined, now: number, wallNow: number): number {
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return now;
  return now - Math.min(2000, Math.max(0, wallNow - startedAt));
}

/**
 * When the arriving panel began to open, as far as the layer can tell, or null while it has not:
 * scene.ts's first paint of it (`panelOpenedAt`) when it has a canvas; for a wireframe, which has
 * none, the shortest arrival (reach, then pull); past the longest arrival, now.
 */
export function arrivalAt(now: number, chosenAt: number, paintedAt: number | null, painted: boolean): number | null {
  if (painted && paintedAt !== null && paintedAt >= chosenAt) return paintedAt;
  if (!painted && now >= chosenAt + CENTRE_REACH_MS + CENTRE_TRAVEL_MS) return chosenAt + CENTRE_REACH_MS + CENTRE_TRAVEL_MS;
  if (now >= chosenAt + CENTRE_ARRIVE_MAX_MS) return now;
  return null;
}

/** When a cue that is ready at `readyAt` starts to dissolve: after its step ends, held at least `minHold`, at most `maxHold`. */
export function dissolveAt(readyAt: number, endedAt: number | null, minHold: number, maxHold: number): number {
  return endedAt === null ? readyAt + maxHold : Math.max(readyAt + minHold, endedAt);
}

/** Opacity of a cue `t` ms in that eases in over `inMs` and out over `outMs` from `outAt`. */
export function envelope(t: number, inMs: number, outAt: number, outMs: number): number {
  if (t <= 0) return 0;
  const a = inMs > 0 ? easeOut(t / inMs) : 1;
  if (t < outAt) return a;
  const k = (t - outAt) / Math.max(1, outMs);
  return k >= 1 ? 0 : a * (1 - easeIn(k));
}

/* ────────────────────────── the carousel ────────────────────────── */

/** Whole turns of the strip before the one it stops in. */
export const CAROUSEL_LAPS = 2;
export const CAROUSEL_SPIN_MS = 1150;
export const CAROUSEL_SETTLE_MS = 170;
export const CAROUSEL_GROW_MS = 220;
export const CAROUSEL_MIN_HOLD_MS = 600;
/** A launch may wait twenty seconds for its window; the carousel does not. */
export const CAROUSEL_MAX_HOLD_MS = 8000;
/** How far past the stop the spin runs before it settles back, in cards. */
export const CAROUSEL_OVERSHOOT = 0.18;
/** The stopped card's size: a whole multiple, so its icon stays crisp. */
export const CAROUSEL_ZOOM = 2;

/** The cards in the order they pass, `laps` turns then the one that stops; `stop` is the index it stops on. */
export function carouselStrip(c: HoloCarousel, laps = CAROUSEL_LAPS): { cards: HoloCarouselEntry[]; stop: number } {
  const n = c.entries.length;
  if (!n) return { cards: [], stop: -1 };
  const target = Math.min(n - 1, Math.max(0, Math.floor(c.target)));
  const cards: HoloCarouselEntry[] = [];
  for (let lap = 0; lap <= Math.max(0, Math.floor(laps)); lap++) cards.push(...c.entries);
  return { cards, stop: Math.max(0, Math.floor(laps)) * n + target };
}

const easeOutQuart = (t: number): number => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 4);

/**
 * Which card is under the reticle `t` ms in, as a fractional index: a spin that decelerates to a
 * little past `stop`, then settles back onto it, like a wheel finding its notch. Exactly `stop` after.
 */
export function carouselTravel(t: number, stop: number, spinMs = CAROUSEL_SPIN_MS, settleMs = CAROUSEL_SETTLE_MS, overshoot = CAROUSEL_OVERSHOOT): number {
  if (stop <= 0 || spinMs <= 0) return Math.max(0, stop);
  if (t <= 0) return 0;
  const over = stop + overshoot;
  if (t < spinMs) return over * easeOutQuart(t / spinMs);
  const k = (t - spinMs) / Math.max(1, settleMs);
  return k >= 1 ? stop : over - overshoot * easeInOut(k);
}

/** 0 to 1 as the stopped card grows to CAROUSEL_ZOOM, with a small pop past it; exactly 1 after. */
export function carouselGrow(t: number, spinMs = CAROUSEL_SPIN_MS, settleMs = CAROUSEL_SETTLE_MS, growMs = CAROUSEL_GROW_MS): number {
  if (growMs <= 0) return t >= spinMs + settleMs ? 1 : 0;
  const k = (t - spinMs - settleMs) / growMs;
  if (k <= 0) return 0;
  if (k >= 1) return 1;
  const c1 = 1.2;
  return 1 + (c1 + 1) * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
}

/** How much a card `d` cards from the reticle is lit while the strip runs: 1 under it, 0 two and a half away. */
export function cardEmphasis(d: number): number {
  return Math.max(0, 1 - Math.abs(d) / 2.5);
}

/* ────────────────────────── typing ────────────────────────── */

/** The helper types one character, then sleeps 12 ms (`Type` in desktopScript, packages/shared/desktop.ts). Held by the test. */
export const KEYS_PACE_MS = 12;
/** Before it types, main asks the helper what is in front (`fgtitle`); about this long. */
export const KEYS_LEAD_MS = 60;
/** The finished text holds at least this long (or the plan's step delay, if longer) before it dissolves. */
export const TYPE_HOLD_MS = 500;
/** A step that never reports back: the box dissolves this long after the text should have finished. */
export const TYPE_MAX_TAIL_MS = 4000;
/** Main types at most 2,000 characters of a step's text. */
export const TYPE_MAX_CHARS = 2000;

/** How many characters the helper has typed `elapsed` ms after the step began. */
export function typedCount(elapsed: number, length: number, pace = KEYS_PACE_MS, lead = KEYS_LEAD_MS): number {
  if (length <= 0 || elapsed < lead) return 0;
  return Math.min(length, Math.floor((elapsed - lead) / Math.max(1, pace)) + 1);
}

/** When the box starts to dissolve: after the step reported back and the hold, or, if it never does, well after the text should be done. */
export function typingOutAt(start: number, length: number, endedAt: number | null, stepDelayMs?: number): number {
  const hold = Math.max(TYPE_HOLD_MS, stepDelayMs ?? 0);
  if (endedAt === null) return start + KEYS_LEAD_MS + length * KEYS_PACE_MS + TYPE_MAX_TAIL_MS;
  return endedAt + hold;
}

/** Stream mode (docs/07 § Streaming safety): the shape of what is typed, never its words. */
export function maskTyped(text: string): string {
  return text.replace(/\S/g, '•');
}

/** Words and the space between them, in order: a word wraps as one piece unless it is longer than a line. */
export function typingTokens(text: string): { text: string; space: boolean }[] {
  return text.split(/(\s+)/).filter((t) => t.length > 0).map((t) => ({ text: t, space: /^\s+$/.test(t) }));
}

/* ────────────────────────── media ────────────────────────── */

export const MEDIA_IN_MS = 300;
export const MEDIA_HOLD_MS = 2000;
export const MEDIA_OUT_MS = 340;
/** The model's highlight takes this long to go once round. */
export const ORBIT_PERIOD_MS = 2400;

/** A layer `depth` deep in the picture card, `t` ms in: whole pixels of sway, deeper layers sway more. */
export function parallax(t: number, depth: number, amplitude: number, periodMs = 2600): number {
  return Math.round(amplitude * depth * Math.sin((t / periodMs) * Math.PI * 2));
}

/** The highlight on its ring, `t` ms in: unit ellipse coordinates, and how near the viewer (1 front, -1 back). */
export function orbitPoint(t: number, periodMs = ORBIT_PERIOD_MS): { angle: number; x: number; y: number; near: number } {
  const angle = ((t / periodMs) % 1) * Math.PI * 2;
  return { angle, x: Math.cos(angle), y: Math.sin(angle), near: Math.sin(angle) };
}

/** How lit a ring dot at `dotAngle` is with the highlight at `angle`: 1 under it, fading over about 50 degrees. */
export function ringGlow(dotAngle: number, angle: number): number {
  let d = Math.abs(dotAngle - angle) % (Math.PI * 2);
  if (d > Math.PI) d = Math.PI * 2 - d;
  return Math.max(0, 1 - d / 0.9);
}

/* ────────────────────────── what an event starts ────────────────────────── */

export type DesktopCue =
  | { kind: 'carousel'; key: string; index: number; carousel: HoloCarousel; label: string; startedAt?: number }
  | { kind: 'typing'; key: string; index: number; text: string; startedAt?: number; stepDelayMs?: number };

/** The animation a `desktop:state` begins, if any: a carousel for a launch or focus that brought one, a typing box for text. */
export function desktopCue(state: DesktopState): DesktopCue | null {
  if (!state.busy || !state.step || typeof state.index !== 'number') return null;
  const step = state.step;
  const key = `${state.startedAt ?? ''}:${state.index}/${state.total ?? ''}:${step.kind}`;
  if ((step.kind === 'launch' || step.kind === 'focus') && state.carousel && state.carousel.entries.length > 0) {
    return { kind: 'carousel', key, index: state.index, carousel: state.carousel, label: stepLabel(step), startedAt: state.startedAt };
  }
  if (step.kind === 'keys' && typeof step.text === 'string' && step.text.length > 0) {
    return { kind: 'typing', key, index: state.index, text: step.text.slice(0, TYPE_MAX_CHARS), startedAt: state.startedAt, stepDelayMs: state.stepDelayMs };
  }
  return null;
}

/** `MODEL · OBJ · 8 VERTICES · 12 EDGES`: the head line of a media hologram, counts only when there is geometry. */
export function mediaHead(media: HoloMedia, name: string, content: HoloContent | null): string {
  const head = mediaLabel(media, name);
  if (media === 'model' && content?.type === 'wire' && content.edges.length > 0) {
    return `${head} · ${content.verts.length} VERTICES · ${content.edges.length} EDGES`;
  }
  return head;
}

/* ────────────────────────── the layer ────────────────────────── */

interface Geometry {
  /** The square's side in CSS px, and in device px. */
  side: number;
  device: number;
  dpr: number;
  /** One chrome pixel in CSS px (`--holo-scale`). */
  p: number;
}

interface Cue {
  readonly el: HTMLElement;
  /** Advance to `now`; false once it has finished and may be removed. */
  frame(now: number): boolean;
  /** What it shows is over: `ok` false when that step failed; `supersede` when a newer action takes the stage. */
  end(now: number, how?: { ok?: boolean; supersede?: boolean }): void;
}

function div(className: string, parent?: HTMLElement): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  parent?.appendChild(el);
  return el;
}

function iconEl(icon: string | undefined, glyph: string, className: string): HTMLElement {
  if (icon) {
    const img = document.createElement('img');
    img.className = className;
    img.src = icon;
    img.alt = '';
    img.draggable = false;
    return img;
  }
  const g = div(`${className} holo-fx-glyph`);
  g.textContent = glyph;
  return g;
}

const px = (v: number, dpr: number): number => Math.round(v * dpr) / dpr;

/** The panel's rect in CSS px on the square. */
function cssRect(geo: Geometry, type: HoloContent['type']): PanelRect & { deviceW: number } {
  const r = panelRect(geo.device, geo.device, type);
  return { x: r.x / geo.dpr, y: r.y / geo.dpr, w: r.w / geo.dpr, h: r.h / geo.dpr, scale: r.scale, deviceW: r.w };
}

function place(el: HTMLElement, r: { x: number; y: number; w: number; h: number }): void {
  el.style.left = `${r.x}px`;
  el.style.top = `${r.y}px`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}

/* ── the carousel ── */

class CarouselCue implements Cue {
  readonly el: HTMLElement;
  private readonly strip: HTMLElement;
  private readonly cards: HTMLElement[] = [];
  private readonly reticle: HTMLElement;
  private readonly stop: number;
  private readonly spin: number;
  private readonly settle: number;
  private readonly grow: number;
  private readonly readyAt: number;
  private readonly pitch: number;
  private readonly cardW: number;
  private endedAt: number | null = null;
  private forcedOut: number | null = null;
  private still = false;

  constructor(cue: Extract<DesktopCue, { kind: 'carousel' }>, private readonly start: number, private readonly geo: Geometry, reduced: boolean) {
    this.el = div('holo-fx-carousel');
    div('holo-fx-band', this.el);
    div('holo-fx-rail', this.el);
    this.strip = div('holo-fx-strip', this.el);
    const { cards, stop } = carouselStrip(cue.carousel, reduced ? 0 : CAROUSEL_LAPS);
    this.stop = stop;
    this.pitch = 48 * geo.p;
    this.cardW = 40 * geo.p;
    cards.forEach((entry, i) => {
      const card = div(i === stop ? 'holo-fx-card target' : 'holo-fx-card', this.strip);
      card.style.left = `${px(i * this.pitch, geo.dpr)}px`;
      card.appendChild(iconEl(entry.icon, (entry.name.trim()[0] ?? '·').toUpperCase(), 'holo-fx-icon'));
      const name = div('holo-fx-card-name', card);
      name.textContent = entry.name;
      this.cards.push(card);
    });
    this.reticle = div('holo-fx-reticle', this.el);
    for (const corner of ['tl', 'tr', 'bl', 'br']) div(`holo-fx-corner ${corner}`, this.reticle);
    const label = div('holo-fx-label', this.el);
    label.textContent = cue.label;
    this.spin = reduced ? 0 : CAROUSEL_SPIN_MS;
    this.settle = reduced ? 0 : CAROUSEL_SETTLE_MS;
    this.grow = reduced ? 0 : CAROUSEL_GROW_MS;
    this.readyAt = start + this.spin + this.settle + this.grow;
  }

  end(now: number, how: { ok?: boolean; supersede?: boolean } = {}): void {
    if (this.endedAt === null) this.endedAt = now;
    if (how.ok === false) this.el.classList.add('failed');
    if (how.supersede && this.forcedOut === null) this.forcedOut = now;
  }

  frame(now: number): boolean {
    const outAt = this.forcedOut ?? dissolveAt(this.readyAt, this.endedAt, CAROUSEL_MIN_HOLD_MS, CAROUSEL_MAX_HOLD_MS);
    if (now >= outAt + CUE_OUT_MS) return false;
    const t = now - this.start;
    const dpr = this.geo.dpr;
    if (!this.still) {
      const travel = carouselTravel(t, this.stop, this.spin, this.settle);
      const grow = carouselGrow(t, this.spin, this.settle, this.grow);
      this.strip.style.transform = `translate3d(${px(this.geo.side / 2 - (travel * this.pitch + this.cardW / 2), dpr)}px,0,0)`;
      for (let i = 0; i < this.cards.length; i++) {
        const card = this.cards[i]!;
        const d = i - travel;
        const lit = cardEmphasis(d);
        if (i === this.stop) {
          const scale = 1 + 0.25 * lit * (1 - grow) + (CAROUSEL_ZOOM - 1) * grow;
          card.style.transform = `scale(${scale})`;
          card.style.opacity = '1';
        } else {
          const push = Math.sign(d) * grow * this.pitch * 0.6;
          card.style.transform = `translate3d(${px(push, dpr)}px,0,0) scale(${1 + 0.25 * lit})`;
          card.style.opacity = String((0.3 + 0.7 * lit) * (1 - 0.82 * grow));
        }
      }
      this.reticle.style.transform = `scale(${1 + (CAROUSEL_ZOOM - 1) * grow})`;
      if (grow > 0) this.el.classList.add('locked');
      // Landed and grown: nothing moves again until it dissolves.
      if (t >= this.spin + this.settle + this.grow) this.still = true;
    }
    const k = (now - outAt) / CUE_OUT_MS;
    if (k > 0) {
      const e = easeIn(k);
      this.el.style.opacity = String(1 - e);
      this.el.style.transform = `scaleY(${Math.max(0.05, 1 - 0.92 * e)})`;
    } else {
      this.el.style.opacity = String(easeOut(t / 160));
    }
    return true;
  }
}

/* ── typing ── */

class TypingCue implements Cue {
  readonly el: HTMLElement;
  private readonly text: HTMLElement;
  private readonly caret: HTMLElement;
  private readonly count: HTMLElement;
  private readonly title: HTMLElement;
  private readonly box: HTMLElement;
  private readonly chars: (HTMLElement | null)[] = [];
  private readonly n: number;
  private shown = 0;
  private endedAt: number | null = null;
  private forcedOut: number | null = null;
  private complete = false;
  private failed = false;
  private lineH: number;

  constructor(private readonly cue: Extract<DesktopCue, { kind: 'typing' }>, private readonly start: number, private readonly geo: Geometry, masked: boolean, private readonly reduced: boolean) {
    this.el = div('holo-fx-type');
    const head = div('holo-fx-type-head', this.el);
    this.title = document.createElement('span');
    this.title.textContent = 'TYPING';
    head.appendChild(this.title);
    this.count = document.createElement('span');
    head.appendChild(this.count);
    this.box = div('holo-fx-type-box', this.el);
    this.text = div('holo-fx-type-text', this.box);
    div('holo-fx-type-scan', this.box);
    const source = masked ? maskTyped(cue.text) : cue.text;
    this.n = source.length;
    for (const token of typingTokens(source)) {
      if (token.space) {
        for (const ch of token.text) {
          if (ch === '\n') { this.text.appendChild(document.createElement('br')); this.chars.push(null); continue; }
          const s = document.createElement('span');
          s.className = 'holo-fx-s';
          s.textContent = ch === '\t' ? '  ' : ' ';
          this.text.appendChild(s);
          this.chars.push(s);
        }
        continue;
      }
      // A word longer than a line may break anywhere; any other wraps whole.
      const word = token.text.length > 24 ? this.text : div('holo-fx-w', this.text);
      for (const ch of token.text) {
        const c = document.createElement('span');
        c.className = 'holo-fx-c';
        c.textContent = ch;
        word.appendChild(c);
        this.chars.push(c);
      }
    }
    this.caret = div('holo-fx-caret', this.text);
    this.lineH = 13 * geo.p;
    this.count.textContent = `0 / ${this.n}`;
  }

  end(now: number, how: { ok?: boolean; supersede?: boolean } = {}): void {
    if (this.endedAt === null) {
      this.endedAt = now;
      if (how.ok === false) {
        // Refused or failed: what the helper did not type is not shown as typed.
        this.failed = true;
        this.el.classList.add('failed');
        this.title.textContent = 'NOT TYPED';
      } else {
        this.complete = true;
      }
    }
    if (how.supersede && this.forcedOut === null) this.forcedOut = now;
  }

  frame(now: number): boolean {
    const outAt = this.forcedOut ?? typingOutAt(this.start, this.n, this.endedAt, this.cue.stepDelayMs);
    if (now >= outAt + CUE_OUT_MS) return false;
    const t = now - this.start;
    const want = this.complete || this.reduced ? this.n : this.failed ? this.shown : typedCount(t, this.n);
    if (want > this.shown) {
      for (let i = this.shown; i < want; i++) {
        const c = this.chars[i];
        if (c) c.classList.add('on', 'hot');
        const cooled = this.chars[i - 3];
        if (cooled) cooled.classList.remove('hot');
      }
      this.shown = want;
      this.count.textContent = `${this.shown} / ${this.n}`;
      this.moveCaret();
    }
    const k = (now - outAt) / CUE_OUT_MS;
    if (k > 0) {
      const e = easeIn(k);
      this.el.style.opacity = String(1 - e);
      this.el.style.transform = `translate3d(0,${px(-6 * this.geo.p * e, this.geo.dpr)}px,0)`;
    } else {
      this.el.style.opacity = String(easeOut(t / 180));
    }
    return true;
  }

  /** The caret after the last character typed, and the text scrolled so its line is the box's last. */
  private moveCaret(): void {
    let last: HTMLElement | null = null;
    for (let i = this.shown - 1; i >= 0 && !last; i--) last = this.chars[i] ?? null;
    const dpr = this.geo.dpr;
    const x = last ? last.offsetLeft + last.offsetWidth : 0;
    const y = last ? last.offsetTop : 0;
    this.caret.style.transform = `translate3d(${px(x, dpr)}px,${px(y + this.geo.p, dpr)}px,0)`;
    const room = this.box.clientHeight - 6 * this.geo.p;
    const lift = Math.min(0, room - (y + this.lineH));
    this.text.style.transform = `translate3d(0,${px(lift, dpr)}px,0)`;
  }
}

/* ── media: image, video, model ── */

class MediaCue implements Cue {
  readonly el: HTMLElement;
  private readonly layers: { el: HTMLElement; depth: number }[] = [];
  private scan: HTMLElement | null = null;
  private track: HTMLElement | null = null;
  private trackPitch = 0;
  private playline: HTMLElement | null = null;
  private filmW = 0;
  private dots: { el: HTMLElement; angle: number }[] = [];
  private star: HTMLElement | null = null;
  private trail: HTMLElement[] = [];
  private ring = { cx: 0, cy: 0, rx: 0, ry: 0 };
  private endedAt: number | null = null;

  constructor(focus: HoloFocus, private readonly media: HoloMedia, private readonly start: number, private readonly geo: Geometry, private readonly reduced: boolean) {
    const p = geo.p;
    const item = focus.item;
    if (media === 'model') {
      this.el = div('holo-fx-orbit');
      const wire = focus.content.type === 'wire' && focus.content.edges.length > 0;
      const r = cssRect(geo, wire ? 'wire' : 'none');
      // Round the wireframe; for a model it could not read, round the cube on its still.
      const span = wire ? r.w : r.h * 0.8;
      const box = { x: r.x + r.w / 2 - span * 0.8, y: r.y + r.h / 2 - span * 0.5, w: span * 1.6, h: span };
      place(this.el, box);
      this.ring = { cx: box.w / 2, cy: box.h / 2, rx: span * 0.72, ry: span * 0.24 };
      const n = 28;
      for (let i = 0; i < n; i++) {
        const angle = (i / n) * Math.PI * 2;
        const dot = div('holo-fx-orbit-dot', this.el);
        dot.style.transform = `translate3d(${px(this.ring.cx + this.ring.rx * Math.cos(angle), geo.dpr)}px,${px(this.ring.cy + this.ring.ry * Math.sin(angle), geo.dpr)}px,0)`;
        this.dots.push({ el: dot, angle });
      }
      for (let i = 0; i < 3; i++) this.trail.push(div('holo-fx-orbit-trail', this.el));
      this.star = div('holo-fx-orbit-star', this.el);
      const label = div('holo-fx-orbit-label', this.el);
      label.textContent = mediaHead(media, item.name, focus.content);
      return;
    }
    const r = cssRect(geo, 'none');
    this.el = div(`holo-fx-media ${media}`);
    place(this.el, r);
    const head = div('holo-fx-media-head', this.el);
    head.textContent = mediaHead(media, item.name, focus.content);
    if (media === 'image') {
      const body = div('holo-fx-media-body', this.el);
      this.layer(div('holo-fx-layer holo-fx-sky', body), 0.3);
      this.layer(div('holo-fx-layer holo-fx-sun', body), 0.6);
      this.layer(div('holo-fx-layer holo-fx-hill back', body), 0.9);
      this.layer(div('holo-fx-layer holo-fx-hill front', body), 1.3);
      if (item.icon) {
        const icon = iconEl(item.icon, '', 'holo-fx-layer holo-fx-pic-icon');
        body.appendChild(icon);
        this.layer(icon, 1.8);
      }
      this.scan = div('holo-fx-scanlines', body);
    } else {
      const film = div('holo-fx-film', this.el);
      this.track = div('holo-fx-film-track', film);
      this.filmW = r.w;
      this.trackPitch = Math.max(16 * p, Math.round((r.w / 3.2) * geo.dpr) / geo.dpr);
      for (let i = 0; i < 6; i++) {
        const frame = div('holo-fx-frame', this.track);
        frame.style.left = `${px(i * this.trackPitch, geo.dpr)}px`;
        frame.style.width = `${px(this.trackPitch - 4 * p, geo.dpr)}px`;
        if (i % 2 === 1 || !item.icon) {
          const play = div('holo-fx-play', frame);
          play.textContent = '▶';
        } else {
          frame.appendChild(iconEl(item.icon, '', 'holo-fx-frame-icon'));
        }
      }
      this.playline = div('holo-fx-playline', film);
    }
    const name = div('holo-fx-media-name', this.el);
    name.textContent = item.name;
  }

  private layer(el: HTMLElement, depth: number): void {
    this.layers.push({ el, depth });
  }

  end(now: number): void {
    if (this.endedAt === null) this.endedAt = now;
  }

  frame(now: number): boolean {
    // The focus moved on before this one arrived: it never shows.
    if (this.endedAt !== null && this.endedAt <= this.start) return false;
    const t = now - this.start;
    const dpr = this.geo.dpr;
    // A model's highlight orbits for as long as it is the focus; a card or a strip is brief.
    const brief = this.media !== 'model';
    const outAt = Math.min(brief ? MEDIA_IN_MS + MEDIA_HOLD_MS : Number.POSITIVE_INFINITY, this.endedAt === null ? Number.POSITIVE_INFINITY : this.endedAt - this.start);
    const alpha = envelope(t, MEDIA_IN_MS, outAt, MEDIA_OUT_MS);
    if (t > 0 && alpha <= 0 && t >= outAt) return false;
    this.el.style.opacity = String(alpha);
    if (t <= 0) return true;
    const pop = brief && !this.reduced ? 0.94 + 0.06 * easeOut(t / MEDIA_IN_MS) : 1;
    this.el.style.transform = pop === 1 ? '' : `scale(${pop})`;
    const motion = this.reduced ? 0 : t;
    const p = this.geo.p;
    for (const { el, depth } of this.layers) {
      el.style.transform = `translate3d(${parallax(motion, depth, 4 * p * dpr) / dpr}px,${parallax(motion + 650, depth, 1.5 * p * dpr) / dpr}px,0)`;
    }
    if (this.scan) this.scan.style.transform = `translate3d(0,${px(((motion / 40) % 3) * p, dpr)}px,0)`;
    if (this.track) this.track.style.transform = `translate3d(${px(-((motion * 0.04 * p) % this.trackPitch), dpr)}px,0,0)`;
    if (this.playline) this.playline.style.transform = `translate3d(${px(((motion % 1600) / 1600) * this.filmW, dpr)}px,0,0)`;
    if (this.star) {
      const o = orbitPoint(motion);
      const at = (angle: number): string => `translate3d(${px(this.ring.cx + this.ring.rx * Math.cos(angle), dpr)}px,${px(this.ring.cy + this.ring.ry * Math.sin(angle), dpr)}px,0)`;
      this.star.style.transform = `${at(o.angle)} scale(${o.near > 0 ? 2 : 1})`;
      this.star.style.opacity = String(o.near > 0 ? 1 : 0.55);
      this.trail.forEach((el, i) => {
        el.style.transform = at(o.angle - (i + 1) * 0.16);
        el.style.opacity = String((0.6 - i * 0.18) * (o.near > 0 ? 1 : 0.6));
      });
      for (const dot of this.dots) dot.el.style.opacity = String(0.25 + 0.75 * ringGlow(dot.angle, o.angle) * (Math.sin(dot.angle) > 0 ? 1 : 0.6));
    }
    return true;
  }
}

/* ── the centre: the old panel's ghost, the new panel's brackets ── */

class GhostCue implements Cue {
  readonly el: HTMLElement;
  private readonly deviceW: number;

  constructor(source: HTMLCanvasElement | null, rect: PanelRect & { deviceW: number }, private readonly start: number, private opensAt: number | null, private readonly geo: Geometry, private readonly reduced: boolean) {
    if (source) {
      const canvas = document.createElement('canvas');
      canvas.width = source.width;
      canvas.height = source.height;
      canvas.getContext('2d')?.drawImage(source, 0, 0);
      canvas.className = 'holo-fx-ghost';
      this.el = canvas as unknown as HTMLElement;
    } else {
      // A wireframe has no canvas to keep: its frame folds in instead.
      this.el = div('holo-fx-ghost holo-fx-brackets');
      for (const corner of ['tl', 'tr', 'bl', 'br']) div(`holo-fx-corner ${corner}`, this.el);
    }
    place(this.el, rect);
    this.deviceW = rect.deviceW;
  }

  end(): void { /* it ends on its own clock */ }

  /**
   * Another focus came while this ghost was holding: hold for that one's panel instead, or, with
   * nothing coming, dissolve from where it is. A ghost already dissolving carries on.
   */
  retarget(now: number, opensAt: number | null): void {
    const holding = this.opensAt !== null && now < Math.max(this.start + CENTRE_OUT_MS, this.opensAt);
    if (holding) this.opensAt = opensAt ?? now;
  }

  frame(now: number): boolean {
    const pose = ghostPose(now - this.start, this.opensAt === null ? null : this.opensAt - this.start);
    if (!pose) return false;
    this.el.style.opacity = String(pose.alpha);
    this.el.style.transform = this.reduced ? '' : `scale(${snapScale(this.deviceW, pose.scale)})`;
    return true;
  }
}

class MaterialiseCue implements Cue {
  readonly el: HTMLElement;
  private readonly line: HTMLElement;

  constructor(rect: PanelRect & { deviceW: number }, private readonly start: number, private readonly geo: Geometry) {
    this.el = div('holo-fx-materialise');
    place(this.el, rect);
    for (const corner of ['tl', 'tr', 'bl', 'br']) div(`holo-fx-corner ${corner}`, this.el);
    this.line = div('holo-fx-scanline', this.el);
    this.el.style.opacity = '0';
  }

  private cancelled = false;

  /** The focus moved on: a bracket that has not begun never does; one that has, finishes. */
  end(now: number): void { if (now < this.start) this.cancelled = true; }

  frame(now: number): boolean {
    if (this.cancelled) return false;
    const t = now - this.start;
    if (t < 0) return true;
    const pose = materialisePose(t);
    if (!pose) return false;
    this.el.style.opacity = String(pose.alpha);
    this.el.style.transform = `scale(${1 + pose.spread})`;
    this.line.style.transform = `translate3d(0,${px(pose.scan * this.el.clientHeight, this.geo.dpr)}px,0)`;
    return true;
  }
}

export interface ActionLayerOptions {
  /** Stream mode: typed text shows as its shape only. */
  streamMode: boolean;
  /** prefers-reduced-motion: things appear and dissolve, nothing spins, sways or orbits. */
  reducedMotion: boolean;
}

/**
 * The layer itself, mounted on a div that covers the globe's square (HologramApp). `setDesktop` and
 * `setScene` take the same events the page already receives; nothing else feeds it.
 */
export class ActionLayer {
  private readonly cues = new Set<Cue>();
  private desktop: { key: string; kind: DesktopCue['kind']; index: number; cue: Cue } | null = null;
  private media: Cue | null = null;
  private arriving: Cue | null = null;
  private readonly ghosts = new Set<GhostCue>();
  /** A focus chosen whose panel has not opened yet. */
  private pending: { focus: HoloFocus; chosenAt: number; key: string; painted: boolean } | null = null;
  private focus: HoloFocus | null = null;
  private focusAt = 0;
  private raf = 0;
  private centre = true;
  private destroyed = false;

  constructor(private readonly host: HTMLElement, private readonly opts: ActionLayerOptions) {}

  /** Off when the globe is the 2D fallback: there is no centre panel to transition, only actions. */
  setCentre(on: boolean): void { this.centre = on; }

  setDesktop(state: DesktopState, now = performance.now()): void {
    if (this.destroyed) return;
    const cue = desktopCue(state);
    const current = this.desktop;
    if (cue && current && current.key === cue.key) return;
    if (current) {
      const ok = state.previous && state.previous.index === current.index ? state.previous.ok : undefined;
      // A carousel gives way to the next carousel, a box to the next box; a carousel and the box
      // after it (open notepad, then type) sit apart, so the carousel still lands before it goes.
      current.cue.end(now, { ok, supersede: cue !== null && cue.kind === current.kind });
      this.desktop = null;
    }
    if (!cue) return;
    const geo = this.geometry();
    const start = localStart(cue.startedAt, now, Date.now());
    const made = cue.kind === 'carousel'
      ? new CarouselCue(cue, start, geo, this.opts.reducedMotion)
      : new TypingCue(cue, start, geo, this.opts.streamMode, this.opts.reducedMotion);
    this.add(made);
    this.desktop = { key: cue.key, kind: cue.kind, index: cue.index, cue: made };
  }

  setScene(scene: HoloScene, now = performance.now()): void {
    if (this.destroyed) return;
    const next = scene.focus;
    const prev = this.focus;
    if ((prev?.item.id ?? null) === (next?.item.id ?? null)) {
      // The same item with more of its content: still arriving, it now opens with the new panel.
      this.focus = next;
      if (this.pending && next) this.pending = { ...this.pending, focus: next, key: contentKey(next.content), painted: next.content.type !== 'wire' };
      return;
    }
    const prevAt = this.focusAt;
    this.focus = next;
    this.focusAt = now;
    this.pending = null;
    if (this.media) { this.media.end(now); this.media = null; }
    if (this.arriving) { this.arriving.end(now); this.arriving = null; }
    if (!this.centre) return;
    const geo = this.geometry();
    // Until the next panel opens (scene.ts turns the globe, reaches, pulls), old ghosts hold; with nothing next they go.
    const holdUntil = next ? now + CENTRE_ARRIVE_MAX_MS : null;
    for (const ghost of this.ghosts) ghost.retarget(now, holdUntil);
    // The panel that was showing, if it ever opened: down to a ghost, through to the next.
    if (prev) {
      const type = prev.content.type;
      const key = contentKey(prev.content);
      const openedAt = type === 'wire' ? prevAt + CENTRE_REACH_MS + CENTRE_TRAVEL_MS : panelOpenedAt(key);
      const source = type === 'wire' ? null : lastPanelFor(key);
      const opened = openedAt !== null && openedAt >= prevAt && now - openedAt >= CENTRE_OPEN_MS / 2;
      if (opened && (source || type === 'wire')) {
        const ghost = new GhostCue(source, cssRect(geo, type), now, holdUntil, geo, this.opts.reducedMotion);
        this.ghosts.add(ghost);
        this.add(ghost);
      }
    }
    if (!next) return;
    this.pending = { focus: next, chosenAt: now, key: contentKey(next.content), painted: next.content.type !== 'wire' };
    this.kick();
  }

  /** The arriving panel has begun to open: the ghosts dissolve into it, its brackets close, its media hologram plays. */
  private arrive(focus: HoloFocus, at: number, now: number): void {
    for (const ghost of this.ghosts) ghost.retarget(now, at);
    const geo = this.geometry();
    this.arriving = new MaterialiseCue(cssRect(geo, focus.content.type), at, geo);
    this.add(this.arriving);
    const media = mediaKindOf(focus.item);
    if (media) {
      const cue = new MediaCue(focus, media, at, geo, this.opts.reducedMotion);
      this.add(cue);
      this.media = cue;
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const cue of this.cues) cue.el.remove();
    this.cues.clear();
    this.desktop = null;
    this.media = null;
    this.arriving = null;
    this.ghosts.clear();
    this.pending = null;
  }

  private geometry(): Geometry {
    const side = this.host.clientWidth || 1;
    const dpr = window.devicePixelRatio || 1;
    const scale = parseFloat(getComputedStyle(this.host).getPropertyValue('--holo-scale'));
    return { side, device: Math.max(1, Math.round(side * dpr)), dpr, p: Number.isFinite(scale) && scale > 0 ? scale : 1 };
  }

  private add(cue: Cue): void {
    this.host.appendChild(cue.el);
    this.cues.add(cue);
    cue.frame(performance.now());
    this.kick();
  }

  private kick(): void {
    if (!this.raf && !this.destroyed) this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (): void => {
    this.raf = 0;
    if (this.destroyed) return;
    const now = performance.now();
    const p = this.pending;
    if (p) {
      const at = arrivalAt(now, p.chosenAt, p.painted ? panelOpenedAt(p.key) : null, p.painted);
      if (at !== null) { this.pending = null; this.arrive(p.focus, at, now); }
    }
    for (const cue of [...this.cues]) {
      if (cue.frame(now)) continue;
      cue.el.remove();
      this.cues.delete(cue);
      if (this.desktop?.cue === cue) this.desktop = null;
      if (this.media === cue) this.media = null;
      if (this.arriving === cue) this.arriving = null;
      if (cue instanceof GhostCue) this.ghosts.delete(cue);
    }
    if (this.cues.size || this.pending) this.raf = requestAnimationFrame(this.tick);
  };
}
