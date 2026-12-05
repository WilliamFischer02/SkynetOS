import { ARMED_INERT } from '@shared/gesture-os-words.js';
import { HOLOGRAM_FAULT_PALETTE, paletteFor, type HologramMood } from '@shared/hologram.js';
import type { ReactionFrame } from '@shared/holo-reaction.js';
import {
  FOCUS_MODE_WORD,
  focusIndex,
  focusOrderFor,
  matrixWords,
  nextFocusMode,
  noteName,
  readFocusMode,
  type MatrixFocus,
  type MatrixFocusMode,
  type MatrixResult
} from '@shared/matrix-focus.js';
import { FAULT } from '@shared/palette.js';
import { nearestPoint, scaleTop, stepInScreen, type ScreenDirection, type VaultGraph } from '@shared/vault-graph.js';
import { drawLens, lensDotRadius, type LensView } from '@shared/matrix-lens.js';
import { PixelFrame, neighboursOf, pixelOf, type CloudPalette, type CloudScene, type CloudScratch } from '@shared/vault-raster.js';
import { rasteriseVoiceGlobe } from '@shared/voice-globe.js';
import type { WorkbenchAction } from '@shared/workbench-control.js';
import type { DeedBy } from '@shared/workbench-deeds.js';
import { HUD_MAX_PITCH, HUD_ROUTE, HudRouter, hudCaptionMax, hudReserve, planHud, turnFor, type HudBox, type HudPlan, type HudWhere } from '@shared/workbench-hud.js';
import { gestureOsArmed } from './gestureOs.js';
import type { WorkbenchController } from './workbench.js';

/**
 * THE MATRIX BESIDE THE GLOBE, AND THE VIEW'S HUD (William, 2026-12-05; docs/11 § The matrix beside
 * the globe, docs/14 § The view's HUD).
 *
 * Outside the Workbench: a second, smaller hologram in the bottom-right foreground of the JARVIS
 * window, the dot matrix of what is in focus (packages/shared/matrix-focus.ts: the Workbench's
 * choice, else the board's selection, else the console's main agent). It turns slowly, marks the
 * focused note, and says whose it is and what it holds. Drag turns it; a click picks a note.
 *
 * Inside: the same matrix pinned to his view (it does not turn with the globe), and beside it a
 * small globe of JARVIS's voice, moved by the levels the orb itself is moved by. A hand's ray picks
 * on them, a grab that starts on the matrix turns the matrix, a select on a note picked already
 * opens it through the deed the wall's files open by (`open-in-editor`, main checks the path), and
 * a select on the voice globe is the MIC switch, with its rule (`talk`, below).
 *
 * HOW IT IS DRAWN. Two small 2D canvases in the stage, beside the WebGL canvas and not in it: the
 * orb's own picture is not touched (docs/14 § Proof reads the WebGL canvas, and it is unchanged).
 * Each is a PixelFrame of whole picture pixels (packages/shared/vault-raster.ts,
 * packages/shared/voice-globe.ts), every one a colour of the window's own palette, put on a canvas
 * whose backing store is the picture and whose CSS size is a whole number of device pixels per
 * picture pixel, at a whole device pixel (packages/shared/workbench-hud.ts `planHud`), with
 * `image-rendering: pixelated`. No blur, no fractional scale, no alpha but "not drawn".
 *
 * WHO DRIVES IT. The renderer's own frame (renderer.ts calls `frame` once a frame); this module
 * starts no timer and no loop of its own, so a paused renderer pauses it and the Workbench probe's
 * frames are not changed by it. It draws at most thirty times a second, and only what moved.
 * Without a bridge that has `vault:matrix` (the probe, an older main) it makes nothing at all.
 */

/** Ask main again this often while shown: a short answer when nothing changed (`have`). */
const POLL_MS = 10_000;
/** Look at what the Workbench has chosen this often, inside. */
const CHOICE_MS = 500;
/** One full turn, at rest. */
const TURN_MS = 120_000;
/** After a hand, a drag or a key, the slow turn waits this long. */
const RESUME_MS = 4_000;
const FRAME_MS = 33;
/** How often the page is asked where the stage and the pieces are. */
const LAYOUT_MS = 250;
const START_PITCH = 0.38;
/** A line said here stays this long. */
const SAY_MS = 4_500;
const FOCUS_MODE_KEY = 'skynet.hologram.matrixFocus';

const SOURCE_WORD: Record<MatrixFocus['source'], string> = { workbench: 'CHOSEN IN THE WORKBENCH', board: 'SELECTED ON THE BOARD', console: "THE CONSOLE'S MAIN AGENT" };

/** The cloud's colours from the window's own palette: the globe's ramp, its amber ramp, and the fault LED for a note that could not be read. */
function cloudPaletteFor(mood: HologramMood): CloudPalette {
  const p = paletteFor(mood);
  return {
    bg: pixelOf(p[0]!),
    line: pixelOf(p[2]!),
    dim: pixelOf(p[3]!),
    ink: pixelOf(p[4]!),
    bright: pixelOf(p[6]!),
    text: pixelOf(p[5]!),
    copper: pixelOf(HOLOGRAM_FAULT_PALETTE[3]),
    copperDark: pixelOf(HOLOGRAM_FAULT_PALETTE[2]),
    fault: pixelOf(FAULT)
  };
}

export interface MatrixFront {
  /** Once a frame, from the renderer: `t` its clock (ms), whether the camera is inside, the orb's levels, the mood. */
  frame(t: number, engaged: boolean, rf: ReactionFrame, mood: HologramMood, reduced: boolean): void;
  destroy(): void;
}

const INERT: MatrixFront = { frame() { /* no bridge: nothing */ }, destroy() { /* nothing made */ } };

interface Piece {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  image: ImageData | null;
  frame: PixelFrame | null;
  /** Client box, CSS pixels, as last laid out. */
  box: HudBox;
  shown: boolean;
}

export function mountMatrixFront(glCanvas: HTMLCanvasElement, workbench: WorkbenchController): MatrixFront {
  const api = typeof window !== 'undefined' ? window.skynet : undefined;
  const stage = glCanvas.parentElement;
  if (!api || typeof api['vault:matrix'] !== 'function' || !stage || typeof document === 'undefined') return INERT;

  /* ── the elements ── */

  const root = document.createElement('div');
  root.className = 'holo-matrix';
  root.setAttribute('aria-live', 'off');
  // Zero-sized and pointer-transparent itself: only its pieces take the mouse, and only where they are drawn.
  root.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;';
  const piece = (label: string, cursor: string): Piece => {
    const canvas = document.createElement('canvas');
    canvas.tabIndex = 0;
    canvas.setAttribute('role', label.startsWith('Talk') ? 'button' : 'img');
    canvas.setAttribute('aria-label', label);
    canvas.style.cssText = `position:absolute;display:none;image-rendering:pixelated;pointer-events:auto;touch-action:none;cursor:${cursor};-webkit-app-region:no-drag;outline:none;`;
    root.appendChild(canvas);
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('no 2D context');
    context.imageSmoothingEnabled = false;
    return { canvas, context, image: null, frame: null, box: { x: 0, y: 0, w: 0, h: 0 }, shown: false };
  };
  let matrix: Piece;
  let voice: Piece;
  try {
    matrix = piece('The dot matrix of what is in focus: drag turns it, a click picks a note, arrows step, Enter opens, F switches what it follows', 'grab');
    voice = piece('Talk to JARVIS: switches the microphone on, then say "Jarvis"', 'pointer');
  } catch {
    return INERT;
  }
  const caption = document.createElement('div');
  caption.style.cssText = [
    'position:absolute', 'display:none', 'flex-direction:column', 'align-items:flex-end', 'gap:0', 'pointer-events:none', 'text-align:right',
    'white-space:nowrap', 'font-family:var(--font-display)', 'letter-spacing:var(--track-label)', 'color:var(--c-ink)'
  ].join(';');
  const lines = [document.createElement('div'), document.createElement('div'), document.createElement('div')];
  for (const [i, line] of lines.entries()) {
    line.style.cssText = `max-width:100%;overflow:hidden;text-overflow:ellipsis;padding:0 var(--s-2);background:var(--c-scrim);color:${i === 0 ? 'var(--c-bright)' : i === 1 ? 'var(--c-ink)' : 'var(--c-mid)'};`;
    caption.appendChild(line);
  }
  root.appendChild(caption);
  // Right after the globe's canvas: over it, and under everything the page puts after it (the corner readouts, the panels).
  glCanvas.insertAdjacentElement('afterend', root);

  /* ── what is shown ── */

  let mode: MatrixFocusMode = 'auto';
  try { mode = readFocusMode(window.localStorage.getItem(FOCUS_MODE_KEY)); } catch { mode = 'auto'; }
  let result: MatrixResult | null = null;
  let graph: VaultGraph | null = null;
  let focus: MatrixFocus | null = null;
  let signature: string | undefined;
  let positions = new Float32Array(0);
  let used = new Float32Array(0);
  let top = 1;
  let neighbours: number[][] = [];
  let projected: Float32Array = new Float32Array(0);
  let order = new Uint32Array(0);
  const cloud: CloudScene = { nodes: [], positions, edges: [], used, top: 1, neighbours: [] };
  const scratch: CloudScratch = { projected, order, flags: new Uint8Array(0), radii: new Float32Array(0) };
  const lens: LensView = { yaw: 0, pitch: START_PITCH, maxRadius: 2, focus: null, selected: null, marked: null, rim: 0 };
  let count = 0;
  let focusAt: number | null = null;
  let hover: number | null = null;
  let picked: number | null = null;
  let yaw = 0;
  let pitch = START_PITCH;
  let held = false;
  let touchedAt = -Infinity;
  let voiceHover = false;
  let focused = false;
  let voiceOn = false;
  let said = '';
  let saidUntil = 0;
  let dirty = true;
  let now = 0;

  const adopt = (next: VaultGraph): void => {
    graph = next;
    const n = next.nodes.length;
    count = n;
    positions = new Float32Array(n * 3);
    used = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const node = next.nodes[i]!;
      positions[i * 3] = node.x;
      positions[i * 3 + 1] = node.y;
      positions[i * 3 + 2] = node.z;
      used[i] = node.opens + node.reads;
    }
    top = scaleTop(Array.from(used));
    neighbours = neighboursOf(n, next.edges);
    projected = new Float32Array(n * 3);
    order = new Uint32Array(n);
    // What the lens draws from, made once per graph: a frame of it makes no object (vault-raster.ts's scratch).
    cloud.nodes = next.nodes;
    cloud.positions = positions;
    cloud.edges = next.edges;
    cloud.used = used;
    cloud.top = top;
    cloud.neighbours = neighbours;
    scratch.projected = projected;
    scratch.order = order;
    scratch.flags = new Uint8Array(n);
    scratch.radii = new Float32Array(n);
    hover = null;
    picked = null;
  };

  const say = (line: string, ms = SAY_MS): void => {
    said = line;
    saidUntil = now + ms;
    if (workbenchInside) workbench.ports.say(line, ms);
    words();
  };
  /** The same, by the name the JARVIS window's gates use. */
  const note = (line: string): void => say(line);

  /* ── asking main ── */

  let asking = false;
  let askedAt = -Infinity;
  let choiceAt = -Infinity;
  let choice = '';
  let workbenchInside = false;

  const ask = (force = false): void => {
    if (asking) return;
    asking = true;
    askedAt = now;
    const chosen = workbenchInside ? workbench.selectedItem : null;
    let session: string | undefined;
    if (workbenchInside && !chosen) {
      try { session = workbench.readout().selectedOrb?.id; } catch { session = undefined; }
    }
    const request = { order: focusOrderFor(mode), ...(chosen ? { path: chosen.path } : {}), ...(session ? { session } : {}), ...(signature && !force ? { have: signature } : {}), ...(force ? { force: true } : {}) };
    api['vault:matrix'](request).then((answer) => {
      asking = false;
      take(answer);
    }, (err: unknown) => {
      asking = false;
      result = { state: 'error', focus: null, error: `THE MATRIX DID NOT ANSWER — ${((err as Error)?.message ?? String(err)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')}` };
      graph = null;
      signature = undefined;
      dirty = true;
      words();
    });
  };

  const take = (answer: MatrixResult): void => {
    result = answer;
    if (answer.state === 'graph') {
      const changed = !focus || focus.root !== answer.focus.root || focus.kind !== answer.focus.kind;
      if (answer.graph) adopt(answer.graph);
      focus = answer.focus;
      signature = answer.signature;
      focusAt = graph ? focusIndex(graph.nodes, focus.file) : null;
      if (changed) { yaw = 0; pitch = START_PITCH; }
    } else {
      graph = null;
      focus = answer.state === 'error' ? answer.focus : null;
      signature = undefined;
      count = 0;
      focusAt = hover = picked = null;
    }
    dirty = true;
    words();
  };

  /** What the Workbench has chosen, as the ask would name it: a change asks at once. */
  const choiceNow = (): string => {
    if (!workbenchInside) return '';
    const item = workbench.selectedItem;
    if (item) return `f:${item.path}`;
    try { return `s:${workbench.readout().selectedOrb?.id ?? ''}`; } catch { return ''; }
  };

  /* ── words ── */

  let shownText = ['', '', ''];
  const setLine = (i: number, text: string): void => {
    if (shownText[i] === text) return;
    shownText[i] = text;
    lines[i]!.textContent = text;
    lines[i]!.style.display = text ? 'block' : 'none';
  };
  const noteLine = (i: number): string => {
    if (!graph) return '';
    const node = graph.nodes[i];
    if (!node) return '';
    const { name, folder } = noteName(node);
    const links = neighbours[i]?.length ?? 0;
    const counts = focus?.kind === 'vault' ? `${node.opens} OPENED · ${node.reads} READ` : `${node.reads} READ BY AGENTS`;
    const state = node.state === 'cloud' ? ' · IN THE CLOUD' : node.state === 'unreadable' ? ' · COULD NOT BE READ' : '';
    return `${name.toUpperCase()}${folder ? ` · ${folder.toUpperCase()}` : ''} · ${counts} · ${links} LINKED${state}`;
  };
  const words = (): void => {
    const tag = mode === 'auto' ? '' : ` · ${mode.toUpperCase()} ONLY`;
    const transient = said && now < saidUntil ? said : '';
    if (!result) {
      setLine(0, `MATRIX${tag}`);
      setLine(1, 'ASKING WHAT IS IN FOCUS');
      setLine(2, transient);
    } else if (result.state === 'none') {
      setLine(0, `MATRIX${tag}`);
      setLine(1, result.why);
      setLine(2, transient);
    } else if (result.state === 'error') {
      setLine(0, `${focus ? focus.label.toUpperCase() : 'MATRIX'}${tag}`);
      setLine(1, result.error);
      setLine(2, transient);
    } else if (graph && focus) {
      const w = matrixWords(focus, graph);
      const at = hover ?? picked ?? focusAt;
      setLine(0, `${w.title}${tag}`);
      setLine(1, at !== null ? noteLine(at) : w.counts);
      setLine(2, transient || (result.note ? `${result.note}` : w.warn ?? w.access));
    }
    matrix.canvas.title = focus ? `${focus.label} — ${SOURCE_WORD[focus.source]}. ${FOCUS_MODE_WORD[mode]} (F switches)` : FOCUS_MODE_WORD[mode];
  };

  /* ── where it sits ── */

  let plan: HudPlan | null = null;
  let planKey = '';
  const place = (p: Piece, side: number, left: number, top_: number, css: number): void => {
    if (!p.frame || p.frame.width !== side) {
      p.canvas.width = side;
      p.canvas.height = side;
      p.context.imageSmoothingEnabled = false;
      p.image = new ImageData(side, side);
      p.frame = new PixelFrame(side, side, new Uint32Array(p.image.data.buffer));
    }
    p.canvas.style.left = `${left}px`;
    p.canvas.style.top = `${top_}px`;
    p.canvas.style.width = `${css}px`;
    p.canvas.style.height = `${css}px`;
    p.canvas.style.display = 'block';
    p.shown = true;
  };
  const hide = (p: Piece): void => {
    if (!p.shown) return;
    p.canvas.style.display = 'none';
    p.shown = false;
  };
  const layout = (inside: boolean): void => {
    const s = stage.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const key = `${s.left},${s.top},${s.width},${s.height},${dpr},${inside}`;
    if (key !== planKey) {
      planKey = key;
      plan = planHud({ x: s.left, y: s.top, w: s.width, h: s.height }, dpr, inside);
      if (plan) {
        place(matrix, plan.matrix.side, plan.matrix.left, plan.matrix.top, plan.matrix.css);
        if (plan.voice) place(voice, plan.voice.side, plan.voice.left, plan.voice.top, plan.voice.css);
        else hide(voice);
        // The words sit over the matrix, their right edge on its right edge.
        caption.style.display = 'flex';
        caption.style.left = 'auto';
        caption.style.right = `${-(plan.matrix.left + plan.matrix.css)}px`;
        caption.style.top = 'auto';
        caption.style.bottom = `${-plan.matrix.top}px`;
        caption.style.maxWidth = `${hudCaptionMax(plan)}px`;
      } else {
        hide(matrix);
        hide(voice);
        caption.style.display = 'none';
      }
      // The strip the HUD keeps: the Workbench's readout stays left of it (hologram.css `.holo-bench`).
      stage.style.setProperty('--hud-reserve', `${hudReserve(plan, s.width)}px`);
      dirty = true;
    }
    // The client boxes, for a hand's ray: read back, so they are where the page really put them.
    if (matrix.shown) { const r = matrix.canvas.getBoundingClientRect(); matrix.box.x = r.left; matrix.box.y = r.top; matrix.box.w = r.width; matrix.box.h = r.height; }
    if (voice.shown) { const r = voice.canvas.getBoundingClientRect(); voice.box.x = r.left; voice.box.y = r.top; voice.box.w = r.width; voice.box.h = r.height; }
  };

  /* ── picking and opening ── */

  /** A client point to the matrix's picture pixels. */
  const toPicture = (clientX: number, clientY: number): { x: number; y: number } | null => {
    if (!matrix.frame || matrix.box.w <= 0) return null;
    return { x: ((clientX - matrix.box.x) / matrix.box.w) * matrix.frame.width, y: ((clientY - matrix.box.y) / matrix.box.h) * matrix.frame.height };
  };
  const reachFor = (by: DeedBy): number => (by === 'hand' ? 9 : 6);
  const hitAt = (clientX: number, clientY: number, by: DeedBy): number | null => {
    const at = toPicture(clientX, clientY);
    return at && count > 0 ? nearestPoint(projected, count, at, reachFor(by)) : null;
  };
  const touched = (): void => { touchedAt = now; };

  /** A note picked: picked again, it opens. Outside the globe nothing opens (the door is inside), and that is said. */
  const choose = (hit: number | null, by: DeedBy): void => {
    touched();
    dirty = true;
    if (hit === null) { picked = null; words(); return; }
    if (hit !== picked) { picked = hit; words(); return; }
    open(hit, by);
  };
  const open = (i: number, by: DeedBy): void => {
    if (!graph || !focus) return;
    const node = graph.nodes[i];
    if (!node) return;
    if (!workbenchInside) { say(`${noteName(node).name.toUpperCase()} OPENS FROM INSIDE THE WORKBENCH — GO INSIDE, THEN PICK IT AGAIN`); return; }
    workbench.perform({ deed: 'open-in-editor', path: `${focus.root}/${node.path}` }, by);
  };

  /**
   * TALK: the voice globe is the window's MIC switch, on (docs/11; docs/07 § JARVIS Voice). There is no
   * microphone for one sentence in this window: MIC ON listens for "Jarvis", and only what follows the
   * wake phrase is heard. A press of the mouse or a key is his: it switches the microphone on, held
   * while hands are armed exactly as MIC ON is (a pinch is a click then). A HAND's select is a pinch,
   * not a press, so it never switches the microphone on: it is told so, and how to talk.
   */
  const talk = async (by: DeedBy): Promise<void> => {
    touched();
    if (by === 'hand') {
      note(voiceOn ? 'LISTENING FOR "JARVIS" — SAY IT, THEN THE SENTENCE' : 'A HAND DOES NOT SWITCH THE MICROPHONE ON — CLICK THIS GLOBE OR PRESS MIC, THEN SAY "JARVIS"');
      return;
    }
    if (gestureOsArmed()) { note(ARMED_INERT); return; }
    try {
      const status = await api['voice:status']();
      voiceOn = status.enabled;
      if (status.enabled) { note(`LISTENING FOR "${status.word.toUpperCase() || 'JARVIS'}" — SAY IT, THEN THE SENTENCE`); return; }
      const next = await api['voice:setEnabled'](true);
      voiceOn = next.enabled;
      note(next.enabled ? `MIC ON — SAY "${next.word.toUpperCase() || 'JARVIS'}", THEN THE SENTENCE` : `MIC — ${next.error ?? next.phase.toUpperCase()}`);
    } catch (err) {
      note(`MIC — ${((err as Error)?.message ?? String(err)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')}`);
    }
  };

  /* ── the mouse and the keys, on the pieces themselves (they never reach the globe's canvas) ── */

  let press: { id: number; x: number; y: number; lastX: number; lastY: number; moved: boolean } | null = null;
  const turnScratch = new Float64Array(2);
  const turnBy = (dx: number, dy: number): void => {
    turnFor(dx, dy, matrix.box.w, turnScratch);
    yaw += turnScratch[0]!;
    pitch = Math.max(-HUD_MAX_PITCH, Math.min(HUD_MAX_PITCH, pitch + turnScratch[1]!));
    touched();
    dirty = true;
  };
  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.stopPropagation();
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false };
    try { matrix.canvas.setPointerCapture(e.pointerId); } catch { /* a pointer already gone */ }
  };
  const onMove = (e: PointerEvent): void => {
    if (press && e.pointerId === press.id) {
      if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 3) { press.moved = true; matrix.canvas.style.cursor = 'grabbing'; }
      if (press.moved) turnBy(e.clientX - press.lastX, e.clientY - press.lastY);
      press.lastX = e.clientX;
      press.lastY = e.clientY;
      return;
    }
    if (e.pointerType === 'touch') return;
    const hit = hitAt(e.clientX, e.clientY, 'mouse');
    if (hit !== hover) { hover = hit; dirty = true; words(); }
  };
  const onUp = (e: PointerEvent): void => {
    if (!press || e.pointerId !== press.id) return;
    const drag = press.moved;
    press = null;
    matrix.canvas.style.cursor = 'grab';
    try { if (matrix.canvas.hasPointerCapture(e.pointerId)) matrix.canvas.releasePointerCapture(e.pointerId); } catch { /* gone */ }
    if (!drag) choose(hitAt(e.clientX, e.clientY, 'mouse'), 'mouse');
  };
  const onCancel = (): void => { press = null; matrix.canvas.style.cursor = 'grab'; };
  const onLeave = (): void => { if (hover !== null) { hover = null; dirty = true; words(); } };
  const DIRECTIONS: Record<string, ScreenDirection> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
  const onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const direction = DIRECTIONS[e.key];
    let done = true;
    if (direction && e.shiftKey) {
      const step = Math.PI / 12;
      if (direction === 'left' || direction === 'right') yaw += direction === 'left' ? -step : step;
      else pitch = Math.max(-HUD_MAX_PITCH, Math.min(HUD_MAX_PITCH, pitch + (direction === 'up' ? -step : step)));
      touched();
      dirty = true;
    } else if (direction) {
      const from = picked ?? focusAt ?? (count > 0 ? nearestPoint(projected, count, { x: (matrix.frame?.width ?? 0) / 2, y: (matrix.frame?.height ?? 0) / 2 }, Infinity) : null);
      const next = from === null ? null : stepInScreen(projected, count, from, direction) ?? from;
      if (next !== null) { picked = next; hover = null; touched(); dirty = true; words(); }
    } else if (e.key === 'Enter') {
      const at = picked ?? focusAt;
      if (at !== null) { if (picked === at) open(at, 'key'); else { picked = at; dirty = true; words(); } }
    } else if (e.key === ' ') {
      held = !held;
      say(held ? 'THE MATRIX IS HELD STILL — SPACE LETS IT TURN' : 'THE MATRIX TURNS', 2000);
    } else if (e.key === 'f' || e.key === 'F') {
      mode = nextFocusMode(mode);
      try { window.localStorage.setItem(FOCUS_MODE_KEY, mode); } catch { /* not kept: it lasts this run */ }
      signature = undefined;
      say(`THE MATRIX ${FOCUS_MODE_WORD[mode]}`);
      ask();
    } else done = false;
    if (done) { e.preventDefault(); e.stopPropagation(); }
  };
  const onVoiceClick = (e: MouseEvent): void => { e.stopPropagation(); void talk('mouse'); };
  const onVoiceKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    void talk('key');
  };
  const onVoiceEnter = (): void => { voiceHover = true; };
  const onVoiceLeave = (): void => { voiceHover = document.activeElement === voice.canvas; };
  const stop = (e: Event): void => { e.stopPropagation(); };
  // The keyboard's place is drawn, in the palette: the rim of the piece that has the focus is lit (no CSS outline here).
  const onFocus = (): void => { focused = true; dirty = true; };
  const onBlur = (): void => { focused = false; dirty = true; };
  const onVoiceFocus = (): void => { voiceHover = true; };
  const onVoiceBlur = (): void => { voiceHover = false; };
  matrix.canvas.addEventListener('focus', onFocus);
  matrix.canvas.addEventListener('blur', onBlur);
  voice.canvas.addEventListener('focus', onVoiceFocus);
  voice.canvas.addEventListener('blur', onVoiceBlur);
  matrix.canvas.addEventListener('pointerdown', onDown);
  matrix.canvas.addEventListener('pointermove', onMove);
  matrix.canvas.addEventListener('pointerup', onUp);
  matrix.canvas.addEventListener('pointercancel', onCancel);
  matrix.canvas.addEventListener('pointerleave', onLeave);
  matrix.canvas.addEventListener('keydown', onKey);
  matrix.canvas.addEventListener('wheel', stop, { passive: true });
  voice.canvas.addEventListener('pointerdown', stop);
  voice.canvas.addEventListener('click', onVoiceClick);
  voice.canvas.addEventListener('keydown', onVoiceKey);
  voice.canvas.addEventListener('pointerenter', onVoiceEnter);
  voice.canvas.addEventListener('pointerleave', onVoiceLeave);

  /* ── a hand's actions, inside: routed before the controller sees them ── */

  const router = new HudRouter();
  const where: HudWhere = { canvas: { x: 0, y: 0, w: 0, h: 0 }, matrix: null, voice: null };
  const rayOff: WorkbenchAction = { kind: 'point', on: false, t: 0 };
  let handHover = false;
  const base = workbench.act;
  /*
   * The controller's one door for every action (`act`), wrapped on THIS instance: a hand's action whose
   * ray is on the HUD is the HUD's (packages/shared/workbench-hud.ts), everything else goes on exactly as
   * it came. The mouse and the keys never come this way to the HUD: its pieces take their own events.
   */
  workbench.act = (action: WorkbenchAction, by: DeedBy = 'key'): void => {
    const route = router.route(action, by, workbenchInside && matrix.shown ? where : null, workbench.ringOpen);
    switch (route) {
      case HUD_ROUTE.hover: {
        rayOff.t = action.t;
        base.call(workbench, rayOff, by);
        const onVoice = router.zone === 'voice';
        const hit = onVoice ? null : hitAt(router.x, router.y, 'hand');
        if (hit !== hover || onVoice !== voiceHover) { hover = hit; voiceHover = onVoice; dirty = true; words(); }
        handHover = true;
        return;
      }
      case HUD_ROUTE.unhover:
        base.call(workbench, action, by);
        if (handHover) { handHover = false; hover = null; voiceHover = false; dirty = true; words(); }
        return;
      case HUD_ROUTE.pick:
        choose(hitAt(router.x, router.y, 'hand'), 'hand');
        return;
      case HUD_ROUTE.talk:
        void talk('hand');
        return;
      case HUD_ROUTE.turnStart:
        touched();
        return;
      case HUD_ROUTE.turn:
        turnBy(router.dx, router.dy);
        return;
      case HUD_ROUTE.turnEnd:
        touched();
        return;
      default:
        base.call(workbench, action, by);
    }
  };

  /* ── the frame ── */

  let palette = cloudPaletteFor('idle');
  let paletteMood: HologramMood = 'idle';
  let lastDraw = -Infinity;
  let lastT = 0;
  let layoutAt = -Infinity;
  let layoutFor = false;
  const zeros = new Array<number>(8).fill(0);

  return {
    frame(t, engaged, rf, mood, reduced) {
      now = t;
      const dt = lastT > 0 ? Math.min(100, t - lastT) : 0;
      lastT = t;
      if (engaged !== workbenchInside) {
        workbenchInside = engaged;
        router.reset();
        handHover = false;
        hover = null;
        voiceHover = false;
        choice = '';
        signature = undefined;
        askedAt = -Infinity;
        dirty = true;
      }
      // Where everything is: read from the page four times a second, not every frame (a read can force a layout).
      if (t - layoutAt >= LAYOUT_MS || layoutFor !== engaged) {
        layoutAt = t;
        layoutFor = engaged;
        layout(engaged);
        // The canvas's own box, for the hand's ray (the whole window inside).
        if (engaged) {
          const r = glCanvas.getBoundingClientRect();
          where.canvas.x = r.left; where.canvas.y = r.top; where.canvas.w = r.width; where.canvas.h = r.height;
          where.matrix = matrix.box;
          where.voice = voice.shown ? voice.box : null;
        }
      }
      if (!plan) return;
      // What is in focus: asked on a change of choice, and every so often.
      if (engaged && t - choiceAt >= CHOICE_MS) {
        choiceAt = t;
        const c = choiceNow();
        if (c !== choice) { choice = c; askedAt = -Infinity; }
      }
      if (t - askedAt >= POLL_MS) ask();
      if (said && t >= saidUntil) { said = ''; words(); }

      if (mood !== paletteMood) { paletteMood = mood; palette = cloudPaletteFor(mood); dirty = true; }
      const turning = !reduced && !held && !press && hover === null && !router.turning && t - touchedAt > RESUME_MS;
      if (turning && dt > 0) { yaw += (dt * 2 * Math.PI) / TURN_MS; dirty = true; }
      const voiceLive = engaged && voice.shown;
      if (t - lastDraw < FRAME_MS || (!dirty && !voiceLive)) return;
      lastDraw = t;

      if (dirty && matrix.frame && matrix.image) {
        dirty = false;
        const f = matrix.frame;
        // The lens (packages/shared/matrix-lens.ts): the ground inside a one-pixel rim, nothing outside it, the cloud filling it.
        lens.rim = result?.state === 'error' ? palette.fault : focused ? palette.bright : hover !== null || router.turning ? palette.ink : palette.line;
        lens.yaw = yaw;
        lens.pitch = pitch;
        lens.maxRadius = lensDotRadius(f.width);
        if (graph && count > 0) {
          lens.focus = hover ?? picked ?? focusAt;
          lens.selected = picked ?? focusAt;
          lens.marked = focusAt;
          projected = drawLens(f, cloud, lens, palette, scratch);
        } else {
          lens.focus = null;
          lens.selected = null;
          lens.marked = null;
          drawLens(f, null, lens, palette, scratch);
        }
        matrix.context.putImageData(matrix.image, 0, 0);
      }
      if (voiceLive && voice.frame && voice.image) {
        voice.frame.clear(0);
        const listening = rf.state === 'listening';
        rasteriseVoiceGlobe(voice.frame, {
          spin: reduced ? 0 : rf.clock * 0.0004,
          outBands: rf.outBands,
          inBands: listening ? rf.inBands : zeros,
          energy: rf.energy,
          hover: voiceHover,
          listening
        }, palette);
        voice.context.putImageData(voice.image, 0, 0);
      }
    },
    destroy() {
      delete (workbench as unknown as { act?: unknown }).act;
      stage.style.removeProperty('--hud-reserve');
      matrix.canvas.removeEventListener('pointerdown', onDown);
      matrix.canvas.removeEventListener('pointermove', onMove);
      matrix.canvas.removeEventListener('pointerup', onUp);
      matrix.canvas.removeEventListener('pointercancel', onCancel);
      matrix.canvas.removeEventListener('pointerleave', onLeave);
      matrix.canvas.removeEventListener('keydown', onKey);
      matrix.canvas.removeEventListener('wheel', stop);
      voice.canvas.removeEventListener('pointerdown', stop);
      voice.canvas.removeEventListener('click', onVoiceClick);
      voice.canvas.removeEventListener('keydown', onVoiceKey);
      voice.canvas.removeEventListener('pointerenter', onVoiceEnter);
      voice.canvas.removeEventListener('pointerleave', onVoiceLeave);
      matrix.canvas.removeEventListener('focus', onFocus);
      matrix.canvas.removeEventListener('blur', onBlur);
      voice.canvas.removeEventListener('focus', onVoiceFocus);
      voice.canvas.removeEventListener('blur', onVoiceBlur);
      root.remove();
    }
  };
}
