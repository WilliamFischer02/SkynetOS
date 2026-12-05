import { useCallback, useEffect, useRef, useState } from 'react';
import type { SkynetBridge } from '@shared/ipc.js';
import {
  nearestPoint, scaleTop, stepInScreen, vaultCaption,
  type ScreenDirection, type VaultGraph, type VaultGraphResult, type VaultNode
} from '@shared/vault-graph.js';
import { PixelFrame, neighboursOf, pixelOf, rasteriseCloud, type CloudPalette } from '@shared/vault-raster.js';
import type { LinkPreviewNote, LinkSkip, LinkTotals, VaultLinksPlan } from '@shared/vault-links.js';
import { isRemote, type Row } from './util.js';
import './vault-matrix.css';

/**
 * The vault matrix (William, 2026-12-05): for an agent whose folder is inside an Obsidian vault,
 * every note in the vault as a dot in a slowly turning cloud, every link between two notes as a
 * line, and each dot as big as the note is used: opened in Obsidian, or read by an agent, since
 * counting began. The data is main's (`console:vault`; packages/shared/vault-graph.ts decides,
 * src/main/services/vault-graph.ts reads the disk); the pixels are packages/shared/vault-raster.ts,
 * which any other window can draw with too. This is the console's frame around them.
 *
 * Drawn the way the MATRIX is (src/renderer/matrix/MatrixView.tsx): into a small buffer of whole
 * pixels, scaled up a whole number of times with no smoothing. Dots are whole-pixel discs, links are
 * one-pixel Bresenham lines, every colour is a --cx-* colour, and depth is shown by an ordered
 * dither and a darker colour of the same palette, never by blending (docs/02 § Anti-mush).
 *
 * MOUNTING. Anywhere in the agent's chat view, as a block: it is a column (a header that folds it,
 * the cloud, a line of words). The cloud is as tall as `--vm-h` (200 --p on the desk, 150 on a
 * phone) unless the parent gives the block a height in a flex column, which it then fills. It
 * renders nothing at all for an agent whose folder is not in a vault, so it can be mounted for every
 * agent. It reads `console:vault` itself, every 30 s while the page is visible, and starts afresh
 * when `row.key` changes.
 *
 * OPENING A NOTE. Enter, or a click on the note already chosen, hands its full path to `onOpenNote`
 * when the parent gives one. Without it the path is shown instead: the console opens github.com
 * pages and nothing else (docs/07), and this does not widen that.
 *
 * LINK NOTES (William, 2026-12-05: "automatically create references / interconnections in all my
 * obsidian files"). On the desk only, never on a device. Pressed, it asks main for a dry run
 * (`console:vaultLinksPlan`, nothing written) and shows the preview under the cloud: the totals,
 * then each note to be written with its new links in the words around them and its block's topics.
 * APPLY (`console:vaultLinksApply`) is asked again in the themed confirmation window by main, with
 * the counts; UNDO LAST RUN (`console:vaultLinksUndo`) too. After either, the cloud reads the vault
 * again, so the new links show as lines. Esc closes the panel when nothing is running.
 */

type Api = SkynetBridge;

const REFRESH_MS = 30_000;
/** The cloud is this many matrix pixels tall, about: the desk's and the phone's. */
const ROWS_DESK = 132;
const ROWS_COMPACT = 84;
/** One turn of the cloud, when nothing is touching it. */
const TURN_MS = 120_000;
const START_PITCH = 0.38;
const MAX_PITCH = 1.25;
/** After a drag or a key, the cloud holds still this long before it turns again. */
const RESUME_MS = 4_000;
/** At most this often is the cloud drawn again (about 30 a second). */
const FRAME_MS = 33;
/** A new answer's dots travel from where they were to where they are now over this long. */
const SETTLE_MS = 700;
const KEY_TURN = Math.PI / 12;
const KEY_TILT = Math.PI / 18;

/** His choice of open or folded for each agent, for the life of the page. */
const openChoice = new Map<string, boolean>();
/** The last answer for each agent, shown again at once when he comes back to it while a fresh one is asked for. */
const lastAnswer = new Map<string, VaultGraphResult>();

// ── the console's palette ────────────────────────────────────────────────────────────────────

const FALLBACK: Record<keyof CloudPalette, string> = {
  bg: '#04090f', line: '#12466e', dim: '#4f8fb8', ink: '#48c8f0', bright: '#b8f4ff',
  text: '#b9dcec', copper: '#c08a3e', copperDark: '#7a5423', fault: '#d2453b'
};
const VARIABLE: Record<keyof CloudPalette, string> = {
  bg: '--cx-bg', line: '--cx-line', dim: '--cx-dim', ink: '--cx-ink', bright: '--cx-bright',
  text: '--cx-text', copper: '--cx-copper', copperDark: '--cx-copper-dark', fault: '--cx-fault'
};

/** Read from the --cx-* variables, so the matrix can never drift from the console's colours. */
function readPalette(el: Element): CloudPalette {
  const style = getComputedStyle(el);
  const out = {} as CloudPalette;
  for (const key of Object.keys(FALLBACK) as (keyof CloudPalette)[]) {
    const value = style.getPropertyValue(VARIABLE[key]).trim();
    out[key] = pixelOf(/^#[0-9a-f]{6}$/i.test(value) ? value : FALLBACK[key]);
  }
  return out;
}

// ── the scene ────────────────────────────────────────────────────────────────────────────────

interface Scene {
  graph: VaultGraph | null;
  count: number;
  /** Where each dot is going, where it came from, and where it is drawn now: x, y, z each. */
  to: Float32Array;
  from: Float32Array;
  shown: Float32Array;
  settleFrom: number;
  settling: boolean;
  /** Screen x, y and depth of each dot in the last frame drawn, and the draw order's scratch. */
  projected: Float32Array;
  order: Uint32Array;
  neighbours: number[][];
  /** Opens and reads together, and the top of the size scale. */
  used: Float64Array;
  top: number;
  width: number;
  height: number;
  yaw: number;
  pitch: number;
  held: boolean;
  touchedAt: number;
  hover: number | null;
  selected: number | null;
  dirty: boolean;
}

const emptyScene = (): Scene => ({
  graph: null,
  count: 0,
  to: new Float32Array(0),
  from: new Float32Array(0),
  shown: new Float32Array(0),
  settleFrom: 0,
  settling: false,
  projected: new Float32Array(0),
  order: new Uint32Array(0),
  neighbours: [],
  used: new Float64Array(0),
  top: 1,
  width: 1,
  height: 1,
  yaw: 0.6,
  pitch: START_PITCH,
  held: false,
  touchedAt: 0,
  hover: null,
  selected: null,
  dirty: true
});

/** Take a new answer into the scene: dots that were there travel from where they are; a chosen note stays chosen. */
function adopt(s: Scene, graph: VaultGraph, now: number, still: boolean): void {
  const previous = new Map<string, number>();
  s.graph?.nodes.forEach((node, i) => previous.set(node.path, i));
  const chosen = s.selected !== null ? s.graph?.nodes[s.selected]?.path ?? null : null;
  const n = graph.nodes.length;
  const to = new Float32Array(n * 3);
  const from = new Float32Array(n * 3);
  const used = new Float64Array(n);
  graph.nodes.forEach((node, i) => {
    to[i * 3] = node.x;
    to[i * 3 + 1] = node.y;
    to[i * 3 + 2] = node.z;
    const was = previous.get(node.path);
    for (let k = 0; k < 3; k++) from[i * 3 + k] = was !== undefined && !still ? s.shown[was * 3 + k]! : to[i * 3 + k]!;
    used[i] = node.opens + node.reads;
  });
  s.graph = graph;
  s.count = n;
  s.to = to;
  s.from = from;
  s.shown = Float32Array.from(from);
  s.settleFrom = now;
  s.settling = !still;
  s.projected = new Float32Array(n * 3);
  s.order = new Uint32Array(n);
  s.neighbours = neighboursOf(n, graph.edges);
  s.used = used;
  s.top = scaleTop(used);
  s.hover = null;
  s.selected = chosen !== null ? graph.nodes.findIndex((node) => node.path === chosen) : null;
  if (s.selected === -1) s.selected = null;
  s.dirty = true;
}

/** One frame: the dots move on towards a new answer, then the shared rasteriser draws them. */
function draw(s: Scene, frame: PixelFrame, palette: CloudPalette, now: number, compact: boolean): void {
  const graph = s.graph;
  if (!graph) {
    frame.clear(palette.bg);
    return;
  }
  if (s.settling) {
    const t = Math.min(1, (now - s.settleFrom) / SETTLE_MS);
    const e = t * (2 - t);
    for (let i = 0; i < s.shown.length; i++) s.shown[i] = s.from[i]! + (s.to[i]! - s.from[i]!) * e;
    if (t >= 1) s.settling = false;
  }
  s.width = frame.width;
  s.height = frame.height;
  s.projected = rasteriseCloud(
    frame,
    { nodes: graph.nodes, positions: s.shown, edges: graph.edges, used: s.used, top: s.top, neighbours: s.neighbours },
    // Up to 9 px at the desk, 7 compact (2026-12-05, "vary the scale of all dots to a higher degree").
    { yaw: s.yaw, pitch: s.pitch, maxRadius: compact ? 3 : 4, focus: s.hover ?? s.selected, selected: s.selected },
    palette,
    { projected: s.projected, order: s.order }
  );
}

// ── words ────────────────────────────────────────────────────────────────────────────────────

function nameOf(node: VaultNode): { name: string; folder: string } {
  const cut = node.path.lastIndexOf('/');
  const file = node.path.slice(cut + 1);
  return { name: node.kind === 'note' ? file.replace(/\.md$/i, '') : file, folder: cut > 0 ? node.path.slice(0, cut) : '' };
}

function stateWords(node: VaultNode): string | null {
  if (node.kind === 'attachment') return 'FILE';
  if (node.state === 'cloud') return 'IN THE CLOUD — NOT READ, ITS OWN LINKS UNKNOWN';
  if (node.state === 'partial') return 'READ IN PART (THE FIRST 256 KB)';
  if (node.state === 'unreadable') return 'COULD NOT BE READ';
  return null;
}

// ── linking the notes ────────────────────────────────────────────────────────────────────────

const count = (n: number, one: string, many = `${one}S`): string => `${n} ${n === 1 ? one : many}`;

/** The preview's totals, a line each. */
function totalsLines(t: LinkTotals & { ms: number }): string[] {
  const lines = [
    `${count(t.toWrite, 'NOTE')} TO WRITE · ${count(t.inlineLinks, 'LINK')} IN THE TEXT · ${count(t.blockEntries, 'TOPIC')} IN ${count(t.newBlocks + t.changedBlocks, 'BLOCK')}`,
    `${t.notes} NOTES LOOKED AT · ${t.unchanged} NEED NOTHING · ${t.ms} MS · NOTHING WRITTEN YET`
  ];
  const caps = Object.entries(t.caps ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  if (caps.length) {
    const blocks = caps.reduce((s, [, n]) => s + n, 0);
    lines.push(`TOPICS PER NOTE, 5 TO 10 BY USE: ${caps.map(([cap, n]) => `${n} AT ${cap}`).join(' · ')} · ${t.atCap} OF ${blocks} FULL · ${t.tagOnlyEntries} ON SHARED TAGS ALONE`);
  }
  const skipped = Object.entries(t.skipped).sort((a, b) => b[1] - a[1]);
  if (skipped.length) lines.push(`NOT WRITTEN: ${skipped.map(([why, n]) => `${n} ${why.toUpperCase()}`).join(' · ')}`);
  if (t.declined > 0) lines.push(`${count(t.declined, 'LINK OR BLOCK', 'LINKS OR BLOCKS')} YOU TOOK OUT AFTER AN EARLIER RUN: LEFT OUT`);
  return lines;
}

/** How long ago, in a few words. */
function ago(ms: number, now: number): string {
  const days = Math.floor((now - ms) / 86_400_000);
  if (days < 1) return 'TODAY';
  if (days < 2) return 'YESTERDAY';
  if (days < 60) return `${days} DAYS AGO`;
  if (days < 730) return `${Math.floor(days / 30)} MONTHS AGO`;
  return `${Math.floor(days / 365)} YEARS AGO`;
}

/** A note's cap of topics and why: "UP TO 7 TOPICS: OPENED 14×, EDITED 3 DAYS AGO, 6 BACKLINKS". */
function capWords(note: LinkPreviewNote, now: number): string {
  const i = note.importance;
  if (!i) return `UP TO ${note.cap} TOPICS`;
  const parts = [i.opens ? `OPENED ${i.opens}×` : 'NEVER OPENED'];
  if (i.reads) parts.push(`READ ${i.reads}× BY AGENTS`);
  if (i.touchedMs > 0) parts.push(`${i.touchedBy === 'visit' ? 'LAST OPENED' : 'EDITED'} ${ago(i.touchedMs, now)}`);
  parts.push(count(i.backlinks, 'BACKLINK'));
  const held = i.held ? ` (KEPT: ${i.cap} IS WITHIN ONE)` : '';
  return `UP TO ${note.cap} TOPICS${held}: ${parts.join(', ')}`;
}

function blockWords(note: LinkPreviewNote): string {
  if (note.blockAction === 'add') return `NEW BLOCK OF ${note.block.length}`;
  if (note.blockAction === 'replace') return `BLOCK OF ${note.block.length} UPDATED`;
  if (note.blockAction === 'remove') return 'BLOCK TAKEN OUT';
  return 'BLOCK AS IT IS';
}

/** Skipped or left notes, by why: a line for each reason, its notes after it. */
function SkipList({ items }: { items: LinkSkip[] }): React.JSX.Element | null {
  if (!items.length) return null;
  const by = new Map<string, string[]>();
  for (const item of items) by.set(item.reason, [...(by.get(item.reason) ?? []), item.path]);
  return (
    <ul className="vl-list">
      {[...by].map(([reason, paths]) => (
        <li key={reason}>
          <span className="vm-warn">{count(paths.length, 'NOTE')} {reason.toUpperCase()}: </span>
          <span className="vl-path">{paths.join(', ')}</span>
        </li>
      ))}
    </ul>
  );
}

interface LinkView {
  busy: 'plan' | 'apply' | 'undo' | null;
  plan: VaultLinksPlan | null;
  /** The previewed run was applied (or tried), so APPLY is spent until the next preview. */
  spent: boolean;
  canUndo: boolean;
  message: string | null;
  fault: string | null;
  skipped: LinkSkip[];
  conflicts: string[];
}

const NO_VIEW: LinkView = { busy: 'plan', plan: null, spent: false, canUndo: false, message: null, fault: null, skipped: [], conflicts: [] };

/**
 * The preview and its buttons, under the cloud. Main asks before anything is written or put back;
 * this panel only asks main.
 */
function LinkPanel({ api, boardId, nodeId, onClose, onChanged }: { api: Api; boardId: string; nodeId: string; onClose: () => void; onChanged: () => void }): React.JSX.Element {
  const [view, setView] = useState<LinkView>(NO_VIEW);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const live = useRef(true);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const fail = (err: unknown): void => {
    if (live.current) setView((v) => ({ ...v, busy: null, fault: ((err as Error)?.message || 'THE PC DID NOT ANSWER').toUpperCase() }));
  };

  const planNow = useCallback((): void => {
    setView({ ...NO_VIEW, busy: 'plan' });
    api['console:vaultLinksPlan'](boardId, nodeId)
      .then((answer) => {
        if (!live.current) return;
        if (!answer.ok) setView({ ...NO_VIEW, busy: null, fault: answer.error });
        else setView({ ...NO_VIEW, busy: null, plan: answer.plan, canUndo: !!answer.plan.lastRun && !answer.plan.lastRun.undone, conflicts: answer.plan.lastRun?.conflicts ?? [] });
      })
      .catch(fail);
  }, [api, boardId, nodeId]);

  useEffect(() => {
    live.current = true;
    planNow();
    panelRef.current?.focus();
    return () => {
      live.current = false;
    };
  }, [planNow]);

  const apply = (): void => {
    const plan = view.plan;
    if (!plan || view.busy) return;
    setView((v) => ({ ...v, busy: 'apply', message: null, fault: null, skipped: [] }));
    api['console:vaultLinksApply'](boardId, nodeId, plan.runId)
      .then((answer) => {
        if (!live.current) return;
        if (!answer.ok) {
          setView((v) => ({ ...v, busy: null, fault: answer.error }));
          return;
        }
        if (answer.cancelled) {
          setView((v) => ({ ...v, busy: null, message: 'CANCELLED: NOTHING WRITTEN' }));
          return;
        }
        setView((v) => ({
          ...v,
          busy: null,
          spent: true,
          canUndo: answer.written > 0,
          message: `${count(answer.written, 'NOTE')} WRITTEN${answer.skipped.length ? ` · ${answer.skipped.length} LEFT AS THEY WERE` : ''} · THE ORIGINALS ARE KEPT FOR UNDO LAST RUN`,
          skipped: answer.skipped,
          conflicts: answer.conflicts
        }));
        onChanged();
      })
      .catch(fail);
  };

  const undo = (): void => {
    if (view.busy) return;
    setView((v) => ({ ...v, busy: 'undo', message: null, fault: null, skipped: [] }));
    api['console:vaultLinksUndo'](boardId, nodeId)
      .then((answer) => {
        if (!live.current) return;
        if (!answer.ok) {
          setView((v) => ({ ...v, busy: null, fault: answer.error }));
          return;
        }
        if (answer.cancelled) {
          setView((v) => ({ ...v, busy: null, message: 'CANCELLED: NOTHING PUT BACK' }));
          return;
        }
        setView((v) => ({
          ...v,
          busy: null,
          spent: true,
          canUndo: answer.left.length > 0,
          message: `${count(answer.restored, 'NOTE')} PUT BACK${answer.already ? ` · ${answer.already} ALREADY AS THEY WERE` : ''}${answer.left.length ? ` · ${answer.left.length} LEFT AS THEY ARE` : ''}`,
          skipped: answer.left,
          conflicts: answer.conflicts
        }));
        onChanged();
      })
      .catch(fail);
  };

  const toggleNote = (path: string): void => {
    setOpened((was) => {
      const next = new Set(was);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !view.busy) {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const { plan } = view;
  const toWrite = plan?.totals.toWrite ?? 0;
  const busyWords = view.busy === 'plan' ? 'READING THE VAULT · NOTHING IS WRITTEN' : view.busy === 'apply' ? 'ASKING, THEN WRITING' : view.busy === 'undo' ? 'ASKING, THEN PUTTING BACK' : null;
  const last = plan?.lastRun ?? null;
  const now = Date.now();

  return (
    <div ref={panelRef} className="vl" role="region" aria-label="Link notes" tabIndex={-1} onKeyDown={onKeyDown}>
      <div className="vl-head">
        <span className="vm-title">LINK NOTES</span>
        <span className="vl-grow" />
        <button type="button" className="vm-mini" disabled={!plan || view.spent || toWrite === 0 || view.busy !== null} onClick={apply} title="Write these links into the notes (asks first)">APPLY</button>
        <button type="button" className="vm-mini" disabled={!view.canUndo || view.busy !== null} onClick={undo} title="Put back the notes the last run wrote (asks first)">UNDO LAST RUN</button>
        <button type="button" className="vm-mini" disabled={view.busy !== null} onClick={planNow} title="Preview again">PREVIEW</button>
        <button type="button" className="vm-mini" disabled={view.busy !== null} onClick={onClose} title="Close (Esc)">CLOSE</button>
      </div>
      <div className="vl-body">
        {busyWords && <div className="vl-line" aria-live="polite">{busyWords}</div>}
        {view.fault && <div className="vl-line vm-fault" role="alert">{view.fault}</div>}
        {view.message && <div className="vl-line vl-done" aria-live="polite">{view.message}</div>}
        {view.conflicts.length > 0 && (
          <div className="vl-line vm-warn">
            {count(view.conflicts.length, 'ONEDRIVE CONFLICT COPY', 'ONEDRIVE CONFLICT COPIES')} OF NOTES IT WROTE, KEPT AND NOT TOUCHED: <span className="vl-path">{view.conflicts.join(', ')}</span>
          </div>
        )}
        <SkipList items={view.skipped} />
        {plan && !view.spent && (
          <>
            {totalsLines(plan.totals).map((line) => <div key={line} className="vl-line">{line}</div>)}
            {last && (
              <div className="vl-line vl-dim">
                LAST RUN {new Date(last.appliedAt).toLocaleString()}: {count(last.written, 'NOTE')} WRITTEN{last.restored ? `, ${last.restored} PUT BACK` : ''}{last.undone ? ' · UNDONE' : ''}
              </div>
            )}
            {plan.notes.length < toWrite && <div className="vl-line vl-dim">THE FIRST {plan.notes.length} OF {toWrite} SHOWN</div>}
            <ul className="vl-notes">
              {plan.notes.map((note) => {
                const isOpen = opened.has(note.path);
                return (
                  <li key={note.path}>
                    <button type="button" className="vl-note" aria-expanded={isOpen} onClick={() => toggleNote(note.path)}>
                      <span className="vl-sign">{isOpen ? '-' : '+'}</span>
                      <span className="vl-path">{note.path.replace(/\.md$/i, '')}</span>
                      <span className="vl-dim"> · {count(note.inline.length, 'LINK')} · {blockWords(note)}</span>
                      {note.blockAction !== 'none' && note.blockAction !== 'remove' && <span className="vl-cap">{capWords(note, now)}</span>}
                    </button>
                    {isOpen && (
                      <ul className="vl-detail">
                        {note.inline.map((link, i) => (
                          <li key={`i${i}`}>
                            <span className="vl-dim">{link.before} </span>
                            <span className="vl-mark">{link.written}</span>
                            <span className="vl-dim"> {link.after}</span>
                            <span className="vl-arrow"> BECOMES </span>
                            <span className="vl-link">{link.link}</span>
                          </li>
                        ))}
                        {note.blockAction !== 'same' && note.block.map((entry, i) => (
                          <li key={`b${i}`}>
                            <span className="vl-arrow">TOPIC </span>
                            <span className="vl-link">{entry.title}</span>
                            <span className="vl-dim"> · {entry.why}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

// ── the component ────────────────────────────────────────────────────────────────────────────

export function VaultMatrix({ api, row, compact, onOpenNote }: { api: Api; row: Row; compact: boolean; onOpenNote?: (path: string) => void }): React.JSX.Element | null {
  return <MatrixFor key={row.key} api={api} row={row} compact={compact} onOpenNote={onOpenNote} />;
}

function MatrixFor({ api, row, compact, onOpenNote }: { api: Api; row: Row; compact: boolean; onOpenNote?: (path: string) => void }): React.JSX.Element | null {
  const { boardId, nodeId } = row.agent;
  const key = row.key;
  const [result, setResult] = useState<VaultGraphResult | undefined>(() => lastAnswer.get(key));
  const [open, setOpen] = useState<boolean>(() => openChoice.get(key) ?? !compact);
  const [loading, setLoading] = useState(false);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [notOpened, setNotOpened] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [linking, setLinking] = useState(false);
  const readRef = useRef<(force: boolean) => void>(() => undefined);
  const scene = useRef<Scene>(emptyScene());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reported = useRef<string | null>(null);
  const still = typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

  // Ask main for this agent's vault: now, then every half minute while the page is visible.
  useEffect(() => {
    let live = true;
    let timer: number | undefined;
    let last = 0;
    const schedule = (): void => {
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, REFRESH_MS);
    };
    const read = (force: boolean): void => {
      last = Date.now();
      setLoading(true);
      api['console:vault'](boardId, nodeId, force)
        .then((answer) => {
          if (!live) return;
          lastAnswer.set(key, answer);
          setResult(answer);
        })
        .catch((err: Error) => {
          if (!live) return;
          // Shown only for an agent already known to be in a vault: any other agent stays without a panel.
          const known = lastAnswer.get(key);
          if (known) setResult({ ok: false, vault: known.ok ? known.graph.vault : known.vault, error: (err.message || 'THE PC DID NOT ANSWER').toUpperCase() });
        })
        .finally(() => {
          if (!live) return;
          setLoading(false);
          schedule();
        });
    };
    function tick(): void {
      if (document.hidden) {
        schedule();
        return;
      }
      read(false);
    }
    const wake = (): void => {
      if (document.hidden || Date.now() - last < 5_000) return;
      window.clearTimeout(timer);
      read(false);
    };
    readRef.current = read;
    read(false);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('skynet:reconnected', wake);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('skynet:reconnected', wake);
    };
  }, [api, boardId, nodeId, key]);

  const graph = result && result.ok ? result.graph : null;

  useEffect(() => {
    if (graph) adopt(scene.current, graph, performance.now(), still);
  }, [graph, still]);

  /** Tell the words below which note is in focus, when that changes. */
  const report = useCallback((): void => {
    const s = scene.current;
    const focus = s.hover ?? s.selected;
    const path = focus !== null ? s.graph?.nodes[focus]?.path ?? null : null;
    if (path !== reported.current) {
      reported.current = path;
      setFocusPath(path);
      setNotOpened(null);
    }
  }, []);

  const openNode = useCallback((index: number): void => {
    const s = scene.current;
    const node = s.graph?.nodes[index];
    if (!s.graph || !node) return;
    const full = `${s.graph.vault}/${node.path}`;
    if (onOpenNote) onOpenNote(full);
    else setNotOpened(full);
  }, [onOpenNote]);

  // The cloud: sized to its stage, drawn about thirty times a second while it moves, not at all while hidden.
  useEffect(() => {
    if (!open) return undefined;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return undefined;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return undefined;
    const palette = readPalette(stage);
    const s = scene.current;

    let image: ImageData | null = null;
    let frame: PixelFrame | null = null;
    let pixel = 2;
    let ratio = 1;
    const resize = (): void => {
      ratio = window.devicePixelRatio || 1;
      const deviceWidth = Math.max(1, Math.round(stage.clientWidth * ratio));
      const deviceHeight = Math.max(1, Math.round(stage.clientHeight * ratio));
      pixel = Math.max(2, Math.round(deviceHeight / (compact ? ROWS_COMPACT : ROWS_DESK)));
      const width = Math.max(16, Math.ceil(deviceWidth / pixel));
      const height = Math.max(16, Math.ceil(deviceHeight / pixel));
      canvas.width = width;
      canvas.height = height;
      // A whole number of device pixels per matrix pixel, so the upscale is exact.
      canvas.style.width = `${(width * pixel) / ratio}px`;
      canvas.style.height = `${(height * pixel) / ratio}px`;
      context.imageSmoothingEnabled = false;
      image = new ImageData(width, height);
      frame = new PixelFrame(width, height, new Uint32Array(image.data.buffer));
      s.dirty = true;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(stage);

    const toFrame = (clientX: number, clientY: number): { x: number; y: number } => {
      const bounds = stage.getBoundingClientRect();
      return { x: ((clientX - bounds.left) * ratio) / pixel, y: ((clientY - bounds.top) * ratio) / pixel };
    };
    const reach = compact ? 8 : 6;

    // Drag to turn; a click without a drag chooses (and a click on the chosen note opens it).
    let pressed: { id: number; x: number; y: number; lastX: number; lastY: number; moved: boolean } | null = null;
    const down = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      pressed = { id: event.pointerId, x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false };
      stage.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent): void => {
      if (pressed && event.pointerId === pressed.id) {
        if (!pressed.moved && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 3) {
          pressed.moved = true;
          setDragging(true);
        }
        if (pressed.moved) {
          const turn = 3 / Math.max(120, stage.clientWidth);
          s.yaw += (event.clientX - pressed.lastX) * turn;
          s.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, s.pitch + (event.clientY - pressed.lastY) * turn));
          s.touchedAt = performance.now();
          s.dirty = true;
        }
        pressed.lastX = event.clientX;
        pressed.lastY = event.clientY;
        return;
      }
      if (compact || event.pointerType === 'touch') return;
      const hit = nearestPoint(s.projected, s.count, toFrame(event.clientX, event.clientY), reach);
      if (hit !== s.hover) {
        s.hover = hit;
        s.dirty = true;
        report();
      }
    };
    const up = (event: PointerEvent): void => {
      if (!pressed || event.pointerId !== pressed.id) return;
      const wasDrag = pressed.moved;
      pressed = null;
      if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
      setDragging(false);
      if (wasDrag) return;
      const hit = nearestPoint(s.projected, s.count, toFrame(event.clientX, event.clientY), reach);
      if (hit !== null && hit === s.selected) openNode(hit);
      else s.selected = hit;
      s.touchedAt = performance.now();
      s.dirty = true;
      report();
    };
    const cancel = (): void => {
      pressed = null;
      setDragging(false);
    };
    const leave = (): void => {
      if (s.hover === null) return;
      s.hover = null;
      s.dirty = true;
      report();
    };
    stage.addEventListener('pointerdown', down);
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', cancel);
    stage.addEventListener('pointerleave', leave);

    let raf = 0;
    let lastDraw = 0;
    let lastTime = performance.now();
    const loop = (now: number): void => {
      raf = window.requestAnimationFrame(loop);
      const dt = Math.min(100, now - lastTime);
      lastTime = now;
      if (document.hidden || !frame || !image) return;
      const turning = !still && !s.held && !pressed && s.hover === null && now - s.touchedAt > RESUME_MS;
      if (turning) {
        s.yaw += (dt * 2 * Math.PI) / TURN_MS;
        s.dirty = true;
      }
      if (s.settling) s.dirty = true;
      if (!s.dirty || now - lastDraw < FRAME_MS) return;
      lastDraw = now;
      s.dirty = false;
      draw(s, frame, palette, now, compact);
      context.putImageData(image, 0, 0);
    };
    raf = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
      stage.removeEventListener('pointerdown', down);
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      stage.removeEventListener('pointercancel', cancel);
      stage.removeEventListener('pointerleave', leave);
    };
  }, [open, compact, still, report, openNode]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const s = scene.current;
    if (!s.graph || s.count === 0) return;
    const directions: Record<string, ScreenDirection> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    const direction = directions[event.key];
    if (direction) {
      event.preventDefault();
      if (event.shiftKey) {
        // Shift and an arrow turn the cloud, for a hand without a mouse.
        if (direction === 'left') s.yaw -= KEY_TURN;
        if (direction === 'right') s.yaw += KEY_TURN;
        if (direction === 'up') s.pitch = Math.max(-MAX_PITCH, s.pitch - KEY_TILT);
        if (direction === 'down') s.pitch = Math.min(MAX_PITCH, s.pitch + KEY_TILT);
      } else if (s.selected === null) {
        s.selected = nearestPoint(s.projected, s.count, { x: s.width / 2, y: s.height / 2 }, Infinity);
      } else {
        const next = stepInScreen(s.projected, s.count, s.selected, direction);
        if (next !== null) s.selected = next;
      }
      s.hover = null;
      s.touchedAt = performance.now();
      s.dirty = true;
      report();
      return;
    }
    if (event.key === 'Enter' && s.selected !== null) {
      event.preventDefault();
      openNode(s.selected);
    } else if (event.key === 'Escape' && s.selected !== null) {
      event.preventDefault();
      event.stopPropagation();
      s.selected = null;
      s.dirty = true;
      report();
    } else if (event.key === ' ') {
      event.preventDefault();
      s.held = !s.held;
      setHeld(s.held);
    }
  };

  const toggle = (): void => {
    const next = !open;
    openChoice.set(key, next);
    setOpen(next);
  };
  const hold = (): void => {
    const s = scene.current;
    s.held = !s.held;
    setHeld(s.held);
  };

  if (!result) return null;

  if (!result.ok) {
    return (
      <section className="vm" aria-label="Vault matrix">
        <div className="vm-head">
          <span className="vm-title">VAULT</span>
          <span className="vm-name">{result.vault.slice(result.vault.lastIndexOf('/') + 1)}</span>
          <span className="vm-counts" />
          <button type="button" className="vm-mini" disabled={loading} onClick={() => readRef.current(true)} title="Read the vault again">RESCAN</button>
        </div>
        <div className="vm-foot"><span className="vm-fault">{result.error}</span></div>
      </section>
    );
  }

  const g = result.graph;
  const caption = vaultCaption(g);
  const focus = focusPath !== null ? g.nodes.find((node) => node.path === focusPath) ?? null : null;
  const focusName = focus ? nameOf(focus) : null;
  const focusState = focus ? stateWords(focus) : null;
  const hint = compact || isRemote() ? 'DRAG TO TURN · TAP A DOT, TAP AGAIN TO OPEN' : 'DRAG OR SHIFT+ARROWS TO TURN · ARROWS TO PICK · ENTER TO OPEN · SPACE TO HOLD';

  return (
    <section className={`vm${open ? ' open' : ''}`} aria-label={`Vault matrix: ${g.name}`}>
      <div className="vm-head">
        <button type="button" className="vm-fold" aria-expanded={open} onClick={toggle} title={open ? 'Fold the vault matrix' : 'Show the vault matrix'}>
          {open ? '-' : '+'} VAULT
        </button>
        <span className="vm-name" title={g.vault}>{g.name}</span>
        <span className="vm-counts" title={caption.counts}>{caption.counts}</span>
        {open && (
          <>
            <button type="button" className="vm-mini" aria-pressed={held} onClick={hold} title={held ? 'Let the cloud turn' : 'Hold the cloud still'}>{held ? 'TURN' : 'HOLD'}</button>
            <button type="button" className="vm-mini" disabled={loading} onClick={() => readRef.current(true)} title="Read the vault again now">RESCAN</button>
            {!isRemote() && (
              <button type="button" className="vm-mini" aria-pressed={linking} onClick={() => setLinking((was) => !was)} title="Preview links between these notes; nothing is written until APPLY">LINK NOTES</button>
            )}
          </>
        )}
      </div>
      {open && (
        <div
          ref={stageRef}
          className={`vm-stage${dragging ? ' dragging' : ''}`}
          tabIndex={0}
          role="application"
          aria-roledescription="vault matrix"
          aria-label={`${g.name}: ${caption.counts}. Arrows pick a note, Enter opens it, Shift and arrows turn the cloud, Space holds it still.`}
          onKeyDown={onKeyDown}
        >
          <canvas ref={canvasRef} className="vm-canvas" aria-hidden="true" />
        </div>
      )}
      {open && linking && !isRemote() && (
        <LinkPanel api={api} boardId={boardId} nodeId={nodeId} onClose={() => setLinking(false)} onChanged={() => readRef.current(true)} />
      )}
      {open && (
        <div className="vm-foot">
          {focus && focusName ? (
            <span className="vm-focus" aria-live="polite">
              <span className="vm-note">{focusName.name}</span>
              {focusName.folder && <span className="vm-folder"> {focusName.folder}/</span>}
              {' · '}
              {focus.kind === 'note' ? `${focus.out} OUT · ${focus.in} IN` : `${focus.in} IN`}
              {` · OPENED ${focus.opens} · READ ${focus.reads}`}
              {focus.unresolved > 0 ? ` · ${focus.unresolved} TO NO NOTE` : ''}
              {focus.ambiguous > 0 ? ` · ${focus.ambiguous} TO MORE THAN ONE` : ''}
              {focusState ? <span className="vm-warn"> · {focusState}</span> : null}
            </span>
          ) : (
            <span className="vm-hint">{hint}</span>
          )}
          {notOpened && (
            <span className="vm-refused">
              NOT OPENED: THE CONSOLE OPENS GITHUB PAGES ONLY. THE NOTE IS AT <span className="vm-path">{notOpened}</span>
            </span>
          )}
          <span className="vm-access">{caption.access}</span>
          {caption.warn && <span className="vm-warn">{caption.warn}</span>}
        </div>
      )}
    </section>
  );
}
