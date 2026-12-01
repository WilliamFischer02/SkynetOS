import type { OrbDrive } from '@shared/orb.js';
import { AGENT_ATLAS, AGENT_LIGHT, BOX, PlaceIndex } from '@shared/workbench-agents-view.js';
import { GLYPH_H, GLYPH_W, cardScale } from '@shared/workbench-cards.js';
import type { SinceReport } from '@shared/workbench-since.js';
import { SINCE_LEGEND_WORDS, SINCE_RING, SK, SinceView, type SinceLine } from '@shared/workbench-since-view.js';
import { ANCHOR, WallSprites, wallAlpha, wallEdge, type WallClock, type WallFrame } from './agents-layer.js';

/**
 * "SINCE YOU LEFT", drawn (docs/14-WORKBENCH-IDEAS § 18; William, 2026-11-30: the first ten seconds
 * of a visit answer WHAT CHANGED). The sequence is packages/shared/workbench-since-view.ts: what is
 * shown, in what order, for how long. This file puts it on the picture and decides nothing.
 *
 *   the words     a plate at the head of the view, from the first frame: since when; the sessions
 *                 waiting on him, by name, first; the totals in words; what the report could not
 *                 say. Departure Mono's own pixels, at a whole multiple.
 *   the places    on the wall, in the order they changed: each lights with a square ring that grows
 *                 through 5, 9 and 13 pixels and stays, a square round its tile, the tile glowing
 *                 inside it for as long as the words are up. A solid square: an agent wrote it.
 *                 Dotted: changed on disk, no agent active. Dotted with a chevron at its upper LEFT
 *                 corner: changed on disk while an agent was active, hand not known. A plus at its upper right
 *                 corner: created. A saltire: missing. The legend under the words is made of the same marks.
 *   afterwards    the words go at ten seconds (or the moment he does anything: `skip`); the marks
 *                 stay until he has looked at each (`seen`), or says all are seen (`seenAll`).
 *
 * Light in the intensity pass, through the agents' layer's sprites (./agents-layer.ts
 * `WallSprites`): the same program, the same atlas, the same rule that a mark hangs from the point of
 * the sphere its file is at and is placed by the GPU, at the whole multiple its tile is drawn at. So
 * a mark sits on its tile's corner at every scale and when the wall breathes, and nothing here can
 * put a colour on the canvas that the post pass did not choose.
 *
 * A frame of it allocates nothing: the words are strings made when the report arrives, and every
 * sprite is written by calls that take whole numbers only.
 *
 * It answers no input and performs nothing. What starts it (arriving inside; the deed `since`) and
 * what skips it (any input) is the controller's to call: `play`, `skip`.
 */

const hundredths = (v: number): number => Math.round(v * 100);
const LI = Object.freeze({
  bright: hundredths(AGENT_LIGHT.bright), lit: hundredths(AGENT_LIGHT.lit), soft: hundredths(AGENT_LIGHT.soft), dim: hundredths(AGENT_LIGHT.dim),
  knock: hundredths(AGENT_LIGHT.knock), ring: 130, mark: 125, glow: 38
});
const LINE = GLYPH_H + 2;
/** From a tile's middle to the corner of its mark: a tile is 11 across, the mark's square 13. */
const HALF = (AGENT_ATLAS.box - 1) >> 1;
/** A legend entry's mark and the room after it, picture units; and from one row of the legend to the next (its marks are 13 high). */
const LEGEND_MARK = AGENT_ATLAS.box + 4;
const LEGEND_ROW = LINE + 4;

export interface SinceStats {
  phase: string;
  /** ms into the entry. */
  t: number;
  lines: number;
  /** Places on the map, how many have lit so far, how many marks are still on the wall, and changed files with no place. */
  places: number;
  lit: number;
  unseen: number;
  unplaced: number;
  sprites: number;
  dropped: number;
}

export class SinceLayer {
  /** The pure half: the sequence. */
  readonly view = new SinceView();
  /** The map the changed files are found on: main's, by way of `setSnapshot`. */
  readonly places = new PlaceIndex();
  readonly sprites: WallSprites;
  /** False only for measuring: the layer then draws nothing, so its cost is a difference. */
  enabled = true;
  private width = 0;
  private height = 0;
  private k = 1;
  private edge = 10;
  /** The lines and the room the words were measured for, and what was found: the widest row in characters, and the legend's rows and width (picture units). */
  private measured: readonly SinceLine[] | null = null;
  private measuredFor = 0;
  /** How many characters a line may be, for the picture as last drawn: worked out when its size changes. */
  private room = 64;
  private cols = 0;
  private legendRows = 0;
  private legendWide = 0;
  private readonly stat = { sprites: 0, dropped: 0 };
  /**
   * WHERE THE LAYERS MEET (2026-11-30). What the words cover on the picture this frame: picture pixels,
   * x from the left, y UP (x, y, w, h); `rectOn` false when they are not up. The world layer's name
   * plates and lens keep off it, and an idle card under it gives way.
   */
  readonly rect = new Int32Array(4);
  rectOn = false;
  private readonly owned: boolean;

  /** `shared`: the agents' layer's sprites, so one program and one atlas serve both. Left out, it makes its own. */
  constructor(gl: WebGL2RenderingContext, shared?: WallSprites) {
    this.owned = !shared;
    this.sprites = shared ?? new WallSprites(gl);
  }

  /* ── data in ── */

  /** The map main sent (the same snapshot the world layer is given). Null: there is none. An event, not a frame. */
  setSnapshot(snapshot: { n: number; entries: readonly { slot: number; path: string }[] } | null): void {
    this.places.set(snapshot);
    this.view.setPlaces(this.places);
  }

  /**
   * The report main sent, already read (`readSinceReport`). `tzOffsetMin` is minutes east of UTC, for
   * the time of day he left; left out, this machine's. Null clears the layer. The entry is not
   * started: `play` does that. An event, not a frame.
   */
  setReport(report: SinceReport | null, tzOffsetMin: number = -new Date().getTimezoneOffset()): void {
    this.view.setReport(report, this.places, { cols: this.columns(), tzOffsetMin });
  }

  setReducedMotion(on: boolean): void { this.view.setReducedMotion(on); }

  /* ── what the controller calls ── */

  /** Start the entry, or start it again (the deed `since`, on): from the top, now. */
  play(sim: WallClock): void { this.view.play(sim.time); }

  /** Any input: over at once. The words are gone with the next frame; every mark is simply there. */
  skip(): void { this.view.skip(); }

  /** He has looked at this file (selected it, or held the lens on it): its mark goes. */
  seen(path: string): boolean { return this.view.markSeen(path); }

  /** "Mark all seen." */
  seenAll(): void { this.view.seenAll(); }

  /** The words are on the picture: for a controller that wants to know whether an input skips anything. */
  get playing(): boolean { return this.view.phase === 'playing'; }

  stats(): SinceStats {
    const v = this.view;
    return { phase: v.phase, t: v.t, lines: v.lines.length, places: v.count, lit: v.lit, unseen: v.unseen, unplaced: v.unplaced, sprites: this.stat.sprites, dropped: this.stat.dropped };
  }

  /* ── the frame ── */

  /** How many characters a line of the words may be, for the picture as last drawn. */
  private columns(): number {
    if (!this.width) return 64;
    return Math.max(24, Math.floor((this.width - 2 * this.edge - 28 * this.k) / (GLYPH_W * this.k)));
  }

  /**
   * Once a frame, into the intensity target, after the agents' layer and before the pointer's marks.
   * `sim` is the Workbench's one clock: the entry runs on it.
   */
  draw(f: WallFrame, drive: Readonly<OrbDrive>, sim: WallClock): void {
    this.stat.sprites = 0; this.stat.dropped = 0;
    this.rectOn = false;
    const alpha = this.enabled ? wallAlpha(f.pose) : 0;
    if (alpha <= 0) return;
    const view = this.view;
    if (!view.report) return;
    view.clock[0] = sim.time;
    view.run();
    const w = f.width, h = f.height;
    if (w !== this.width || h !== this.height) {
      // The picture changed size (a resize, another display): the words are set again for it. An event, not a frame.
      this.width = w; this.height = h; this.k = cardScale(w, h) | 0; this.edge = wallEdge(w, h);
      this.room = this.columns() | 0;
      view.setCols(this.room);
    }
    const s = this.sprites;
    s.begin();
    this.marks();
    if (view.wordsShown) this.words();
    this.stat.sprites = s.count; this.stat.dropped = s.dropped;
    s.flush(f, drive, this.places.n, alpha);
  }

  /** On the wall: each changed place's ring while it lights, then its mark, at the scale of its tile. */
  private marks(): void {
    const view = this.view;
    const s = this.sprites;
    const xyz = this.places.xyz;
    const A = AGENT_ATLAS;
    const lit = view.wordsShown;
    for (let i = 0; i < view.count; i++) {
      const stage = view.stage(i);
      if (stage < 0) continue;
      const slot = view.slot[i]!;
      if (slot * 3 + 2 >= xyz.length) continue;
      const kind = view.kind[i]!;
      // Dotted is doubt: a change seen on disk that no agent's write explains (one made while an agent was active is still that).
      const dotted = kind & SK.agent ? 0 : 1;
      s.wall(xyz, slot * 3, ANCHOR.wallScaled);
      if (stage < SINCE_RING.length) {
        const r = SINCE_RING[stage]!;
        const half = (r - 1) >> 1;
        s.rect(-half, half, r, 1, LI.ring, 0, 100, dotted, 1);
        s.rect(-half, -half, r, 1, LI.ring, 0, 100, dotted, 1);
        s.rect(-half, -half + 1, 1, r - 2, LI.ring, 0, 100, dotted, 1);
        s.rect(half, -half + 1, 1, r - 2, LI.ring, 0, 100, dotted, 1);
        continue;
      }
      // While the entry plays a place that has lit STAYS lit: its tile glows (every second pixel of it, when no
      // agent's write explains the change). Afterwards the outline alone is left.
      if (lit) s.rect(-HALF + 1, -HALF + 1, A.box - 2, A.box - 2, LI.glow, 0, 100, dotted, 1);
      // The mark: a square just outside the tile. Dotted when no agent's write explains the change; and
      // where it was created or is missing, its upper right corner is a plus or a saltire.
      const special = kind & (SK.created | SK.missing);
      s.bitmap(-HALF, -HALF, A.boxX, A.boxY + ((dotted ? BOX.dotted : 0) | (special ? BOX.open : 0)) * A.boxPitch, A.box, A.box, 1, LI.mark, 0, 100, 0);
      if (special) s.bitmap(HALF - 2, HALF - 2, A.markX + (kind & SK.missing ? A.markPitch : 0), A.markY, A.mark, A.mark, 1, LI.mark, 0, 100, 0);
      // While an agent was active: the prompt's chevron on the upper left corner, on a patch that puts out the square's own dots there.
      if (kind & SK.command) {
        s.rect(-HALF - 3, HALF - 3, A.mark + 2, A.mark + 2, 0, LI.knock, 100, 0, 1);
        s.bitmap(-HALF - 2, HALF - 2, A.markX + 2 * A.markPitch, A.markY, A.mark, A.mark, 1, LI.mark, 0, 100, 0);
      }
    }
  }

  /** How wide the words are, and how the legend falls into rows: measured when the lines or the picture change, never per frame. */
  private measure(): void {
    const view = this.view;
    const room = this.room;
    if (this.measured === view.lines && this.measuredFor === room) return;
    this.measured = view.lines;
    this.measuredFor = room;
    let cols = 0;
    for (const line of view.lines) if (line.text.length > cols) cols = line.text.length;
    this.layLegend(0, 0, 0, 1, room * GLYPH_W);
    const legend = Math.ceil(this.legendWide / GLYPH_W);
    this.cols = legend > cols ? legend : cols;
  }

  /**
   * The legend: each mark beside its meaning, left to right, on to another row when the next entry
   * would not fit in `room` picture units. It is made of what is on the wall. `draw` 0 only measures
   * (`legendRows`, `legendWide`); 1 writes it from (x, y), the lower left of its first row's words.
   */
  private layLegend(draw: number, x: number, y: number, k: number, room: number): void {
    const s = this.sprites;
    const L = this.view.legend, W = SINCE_LEGEND_WORDS, A = AGENT_ATLAS;
    let at = 0, row = 0, wide = 0, any = 0;
    for (let n = 0; n < 5; n++) {
      if (!(n === 0 ? L.agent : n === 1 ? L.disk : n === 2 ? L.created : n === 3 ? L.missing : L.command)) continue;
      const words = n === 0 ? W.agent : n === 1 ? W.disk : n === 2 ? W.created : n === 3 ? W.missing : W.command;
      const mark = n < 2 ? LEGEND_MARK : A.mark + 4;
      const w = mark + words.length * GLYPH_W;
      if (at > 0 && at + w > room) { row++; at = 0; }
      if (draw) {
        const px = x + at * k, py = y - row * LEGEND_ROW * k;
        if (n < 2) s.bitmap(px, py - ((A.box - GLYPH_H) >> 1) * k, A.boxX, A.boxY + (n === 1 ? BOX.dotted : 0) * A.boxPitch, A.box, A.box, k, LI.mark, 0, 100, 0);
        else s.bitmap(px, py + 3 * k, A.markX + (n === 3 ? A.markPitch : n === 4 ? 2 * A.markPitch : 0), A.markY, A.mark, A.mark, k, LI.mark, 0, 100, 0);
        s.text(words, px + mark * k, py, k, LI.soft, 100);
      }
      at += w;
      if (at > wide) wide = at;
      at += 3 * GLYPH_W;
      any = 1;
    }
    if (!draw) { this.legendRows = any ? row + 1 : 0; this.legendWide = wide; }
  }

  /** At the head of the view: the plate and its lines, and under them the legend once the first place has lit. */
  private words(): void {
    const view = this.view;
    const s = this.sprites;
    const k = this.k;
    this.measure();
    const lines = view.lines;
    // Room is kept for the legend from the start, so the plate does not jump when it arrives.
    const legendRows = !view.quiet && view.count > 0 ? this.legendRows : 0;
    const pw = (this.cols * GLYPH_W + 16) * k;
    const ph = (lines.length * LINE + legendRows * LEGEND_ROW + 6) * k;
    const x0 = (this.width - pw) >> 1;
    const y0 = this.height - this.edge - 6 * k - ph;
    s.screen(x0 < this.edge ? this.edge : x0, y0);
    this.rect[0] = x0 < this.edge ? this.edge : x0; this.rect[1] = y0; this.rect[2] = pw; this.rect[3] = ph;
    this.rectOn = true;
    // The plate: it puts out the wall behind it; a rule down its left, lit from the upper left like a card.
    s.rect(0, 0, pw, ph, 3, LI.knock, 100, 0, k);
    s.rect(0, ph - k, pw, k, LI.lit, 0, 100, 0, k);
    s.rect(0, 0, pw, k, LI.dim, 0, 100, 0, k);
    s.rect(0, k, 2 * k, ph - 2 * k, LI.bright, 0, 100, 0, k);
    s.rect(pw - k, k, k, ph - 2 * k, LI.dim, 0, 100, 0, k);
    const x = 9 * k;
    let y = ph - (4 + GLYPH_H) * k;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const tone = line.tone;
      // What he should not miss is marked by a bar, not by a colour.
      if (tone === 'alert') s.rect(4 * k, y + k, 3 * k, (GLYPH_H - 3) * k, LI.bright, 0, 100, 0, k);
      s.text(line.text, x, y, k, tone === 'head' || tone === 'alert' ? LI.bright : tone === 'body' ? LI.lit : LI.soft, 100);
      y -= LINE * k;
    }
    if (legendRows > 0 && view.legendShown) this.layLegend(1, x, y - 3 * k, k, this.measuredFor * GLYPH_W);
  }

  destroy(): void {
    if (this.owned) this.sprites.destroy();
  }
}
