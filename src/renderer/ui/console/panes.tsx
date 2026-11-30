import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import {
  EFFORT_CHOICES, EFFORT_LABEL, MODEL_CHOICES, MODEL_LABEL, agentKey, loadoutOn, normaliseAgentPrefs,
  type AgentCandidate, type AgentPrefs, type CheckState, type CiSummary, type ConsoleGroup, type ConsolePrefs,
  type EffortChoice, type FeedEntry, type GroupPost, type LoadoutView, type ModelChoice
} from '@shared/console.js';
import type { SkynetBridge } from '@shared/ipc.js';
import '../console.css';
import './panes.css';
import { LIGHT_WORD, ago, attachFiles, clock, isRemote, withAttachments, type Attachment, type Row } from './util.js';

/**
 * The console's panes (docs/12-CONSOLE.md): what the main area shows for an agent (its
 * conversation, its terminal, its pull requests and CI, its kit), for a group chat, and for the
 * review queue across every agent; and the two dialogs. Views over main: nothing here decides.
 */

type Api = SkynetBridge;

/* ───────────────────────────── text ───────────────────────────── */

/** Prose with fenced code kept as code. Nothing is interpreted as markup: it is text from a model. */
export function Prose({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/```[a-zA-Z0-9_+-]*\n?/);
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1
        ? <pre key={i} className="cx-code">{part.replace(/\n$/, '')}</pre>
        : part.trim() ? <div key={i} className="cx-prose">{part.trim()}</div> : null))}
    </>
  );
}

/* ───────────────────────────── the composer ───────────────────────────── */

export function Composer(props: {
  api: Api;
  placeholder: string;
  sendLabel: string;
  disabled?: boolean;
  onSend: (text: string) => Promise<boolean>;
  side?: React.ReactNode;
  inputRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
}): React.JSX.Element {
  const { api, onSend } = props;
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement | null>(null);

  const add = useCallback((list: File[]): void => {
    if (list.length) void attachFiles(api, list, setFiles);
  }, [api]);

  const sending = files.some((f) => !f.path && !f.error);
  const ready = (draft.trim().length > 0 || files.some((f) => f.path)) && !sending && !busy && !props.disabled;

  const send = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    try {
      if (await onSend(withAttachments(draft, files))) { setDraft(''); setFiles([]); }
    } finally { setBusy(false); }
  };

  return (
    <form
      className={`cx-composer${over ? ' over' : ''}`}
      onSubmit={(event) => { event.preventDefault(); void send(); }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => { event.preventDefault(); setOver(false); add(Array.from(event.dataTransfer.files)); }}
    >
      {files.length > 0 && (
        <div className="cx-files">
          {files.map((file) => (
            <span key={file.id} className={`cx-file${file.error ? ' fault' : file.path ? ' ok' : ''}`} title={file.error ?? file.path ?? 'Sending to the PC…'}>
              {file.name}
              {file.error ? ` — ${file.error}` : file.path ? '' : ` ${Math.round(file.progress * 100)}%`}
              <button type="button" className="cx-file-x" title="Remove this attachment" aria-label={`Remove ${file.name}`} onClick={() => setFiles((l) => l.filter((f) => f.id !== file.id))}>×</button>
            </span>
          ))}
        </div>
      )}
      <div className="cx-composer-row">
        <button type="button" className="cx-btn cx-attach" disabled={props.disabled} title="Attach images or files (or drop them here, or paste an image)" aria-label="Attach" onClick={() => picker.current?.click()}>+</button>
        <input ref={picker} type="file" multiple hidden onChange={(event) => { add(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
        <textarea
          ref={(el) => { if (props.inputRef) props.inputRef.current = el; }}
          value={draft}
          rows={2}
          disabled={props.disabled}
          placeholder={over ? 'DROP TO ATTACH' : props.placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={(event) => {
            const pasted = Array.from(event.clipboardData.files);
            if (pasted.length) { event.preventDefault(); add(pasted); }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
          }}
          aria-label="Prompt"
        />
        <div className="cx-composer-side">
          {props.side}
          <button type="submit" className="cx-btn primary" disabled={!ready} title={`${props.sendLabel} (Enter)`}>{props.sendLabel}</button>
        </div>
      </div>
    </form>
  );
}

/* ───────────────────────────── the conversation ───────────────────────────── */

type Block = { kind: 'entry'; entry: FeedEntry } | { kind: 'tools'; id: number; lines: string[] };

function blocksOf(feed: FeedEntry[]): Block[] {
  const out: Block[] = [];
  for (const entry of feed) {
    const last = out[out.length - 1];
    if (entry.role === 'tool') {
      if (last?.kind === 'tools') last.lines.push(entry.text);
      else out.push({ kind: 'tools', id: entry.id, lines: [entry.text] });
    } else out.push({ kind: 'entry', entry });
  }
  return out;
}

export function ChatView({ api, row }: { api: Api; row: Row }): React.JSX.Element {
  const sessionId = row.session?.mode === 'embedded' ? row.session.id : null;
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);

  useEffect(() => {
    setFeed([]);
    setError(null);
    if (!sessionId) return;
    let live = true;
    api['console:feed'](sessionId)
      .then((list) => { if (live) setFeed(list); })
      .catch((err: Error) => { if (live) setError(err.message); });
    const off = api.on('console:feed', (item) => {
      if (item.sessionId !== sessionId) return;
      setFeed((list) => (list.some((e) => e.id === item.entry.id) ? list : [...list, item.entry]));
    });
    const again = (): void => { api['console:feed'](sessionId).then((list) => { if (live) setFeed(list); }).catch(() => undefined); };
    window.addEventListener('skynet:reconnected', again);
    return () => { live = false; off(); window.removeEventListener('skynet:reconnected', again); };
  }, [api, sessionId]);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [feed, row.light]);

  const blocks = useMemo(() => blocksOf(feed), [feed]);
  const status = row.status;

  return (
    <div
      className="cx-chat"
      ref={box}
      onScroll={(event) => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
    >
      {error && <div className="cx-box fault" role="alert">COULD NOT READ THE CONVERSATION<br />{error}</div>}
      {!sessionId && <div className="cx-box dim">{row.light === 'external' ? 'RUNNING IN ITS OWN WINDOW — THE CONSOLE CAN ONLY SHOW SESSIONS IT STARTED.' : 'NOT RUNNING. SEND A TASK BELOW AND IT STARTS WITH IT.'}</div>}
      {sessionId && !feed.length && !error && <div className="cx-box dim">NOTHING SAID YET.<br />THIS VIEW SHOWS WHAT YOU SEND, WHAT THE AGENT DOES, AND WHAT IT CONCLUDES. THE TERMINAL TAB HAS EVERY WORD.</div>}
      {blocks.map((block) => {
        if (block.kind === 'tools') {
          const shown = block.lines.slice(-4);
          return (
            <div key={`t${block.id}`} className="cx-msg tools">
              {block.lines.length > shown.length && <div className="cx-tool more">+ {block.lines.length - shown.length} EARLIER STEPS</div>}
              {shown.map((line, i) => <div key={i} className="cx-tool">{line}</div>)}
            </div>
          );
        }
        const e = block.entry;
        if (e.role === 'note') return <div key={e.id} className="cx-msg note">{e.text}</div>;
        return (
          <div key={e.id} className={`cx-msg ${e.role}${e.from ? ' relayed' : ''}`}>
            <div className="cx-msg-head">{e.role === 'user' ? (e.from ?? 'YOU') : row.agent.name}<span>{clock(e.at)}</span></div>
            <Prose text={e.text} />
          </div>
        );
      })}
      {sessionId && (row.light === 'working' || row.light === 'starting') && (
        <div className="cx-msg note live">{LIGHT_WORD[row.light]}{status?.tool ? ` · ${status.tool.toUpperCase()}` : ''}…</div>
      )}
      {sessionId && row.light === 'needs-input' && <div className="cx-msg note warn">{status?.detail ?? 'WAITING FOR YOU'}</div>}
    </div>
  );
}

/* ───────────────────────────── the terminal ───────────────────────────── */

/** The hologram's blues, as a terminal theme: the session reads as part of the same instrument. */
const TERM_THEME = {
  background: '#04090f', foreground: '#b9dcec', cursor: '#b8f4ff', cursorAccent: '#04090f', selectionBackground: '#12466e',
  black: '#04090f', red: '#e0685c', green: '#6fd08a', yellow: '#e0b04a', blue: '#48a8f0', magenta: '#b48cf0', cyan: '#48c8f0', white: '#cfe6f2',
  brightBlack: '#3d6f8f', brightRed: '#f08a80', brightGreen: '#9be8b0', brightYellow: '#f0cf7a',
  brightBlue: '#7cc4ff', brightMagenta: '#cdb0ff', brightCyan: '#b8f4ff', brightWhite: '#ffffff'
};

interface TermEntry { term: Terminal; host: HTMLDivElement; queue: string[] | null }
/** One terminal per session for the life of the page, so a tab keeps its scrollback when it is left. */
const terms = new Map<string, TermEntry>();
let dataWired = false;

function wireData(api: Api): void {
  if (dataWired) return;
  dataWired = true;
  api.on('console:data', ({ sessionId, data }) => {
    const entry = terms.get(sessionId);
    if (!entry) return;
    if (entry.queue) entry.queue.push(data);
    else entry.term.write(data);
  });
}

/** Drop the terminals of sessions main has forgotten. */
export function pruneTerminals(known: Set<string>): void {
  for (const [id, entry] of terms) {
    if (known.has(id)) continue;
    entry.term.dispose();
    terms.delete(id);
  }
}

export function TerminalView({ api, sessionId }: { api: Api; sessionId: string }): React.JSX.Element {
  const stage = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    wireData(api);
    const box = stage.current;
    if (!box) return;
    let entry = terms.get(sessionId);
    if (!entry) {
      const scale = Number(getComputedStyle(document.documentElement).getPropertyValue('--term-scale')) || 1;
      const narrow = window.innerWidth < 700;
      const term = new Terminal({
        fontFamily: '"Cascadia Mono", "Cascadia Code", Menlo, Consolas, "Departure Mono", monospace',
        fontSize: Math.round((narrow ? 11 : 14) * scale),
        lineHeight: 1.15,
        cursorBlink: true,
        scrollback: 6000,
        theme: TERM_THEME
      });
      const host = document.createElement('div');
      host.className = 'cx-term';
      const made: TermEntry = { term, host, queue: [] };
      terms.set(sessionId, made);
      term.open(host);
      term.onData((data) => { void api['console:write'](sessionId, data).catch(() => undefined); });
      api['console:buffer'](sessionId)
        .then((buffer) => {
          if (buffer?.data) term.write(buffer.data);
          for (const chunk of made.queue ?? []) term.write(chunk);
          made.queue = null;
        })
        .catch(() => { made.queue = null; });
      entry = made;
    }
    const mine = entry;
    box.replaceChildren(mine.host);
    const fit = (): void => {
      if (!box.clientWidth) return;
      // What xterm's own fit addon reads: the renderer's measured cell.
      const core = (mine.term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } } })._core;
      const cell = core?._renderService?.dimensions?.css?.cell;
      if (!cell || !cell.width || !cell.height) return;
      const cols = Math.max(40, Math.floor((box.clientWidth - 14) / cell.width));
      // The stage has padding above the text; a row that does not wholly fit is not a row.
      const rows = Math.max(10, Math.floor((box.clientHeight - 12) / cell.height));
      if (cols === mine.term.cols && rows === mine.term.rows) return;
      mine.term.resize(cols, rows);
      void api['console:resize'](sessionId, cols, rows).catch(() => undefined);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    const first = window.setTimeout(fit, 60);
    // Output printed while a device's link was down never arrived. Draw the PC's copy again.
    const refill = (): void => {
      api['console:buffer'](sessionId).then((buffer) => { mine.term.reset(); if (buffer?.data) mine.term.write(buffer.data); }).catch(() => undefined);
    };
    window.addEventListener('skynet:reconnected', refill);
    return () => { observer.disconnect(); window.clearTimeout(first); window.removeEventListener('skynet:reconnected', refill); };
  }, [api, sessionId]);

  return <div className="cx-stage" ref={stage} />;
}

/* ───────────────────────────── model and effort ───────────────────────────── */

function Segmented<T extends string>(props: {
  label: string; value: T; options: readonly T[]; words: Record<T, string>; onPick: (value: T) => void; hint: string;
}): React.JSX.Element {
  return (
    <div className="cx-seg" role="radiogroup" aria-label={props.label}>
      <span className="cx-seg-label">{props.label}</span>
      {props.options.map((option) => (
        <button
          type="button" key={option} role="radio" aria-checked={option === props.value}
          className={`cx-seg-btn${option === props.value ? ' on' : ''}`}
          title={`${props.label} ${props.words[option]} — ${props.hint}`}
          onClick={() => props.onPick(option)}
        >{props.words[option]}</button>
      ))}
    </div>
  );
}

export function Choices({ api, row, onNote }: { api: Api; row: Row; onNote: (tone: 'ok' | 'fault', text: string) => void }): React.JSX.Element {
  const choose = (patch: Partial<AgentPrefs>): void => {
    api['console:choose'](row.agent.boardId, row.agent.nodeId, patch)
      .then((result) => {
        if (!result.ok) onNote('fault', result.error ?? 'NOT SAVED');
        else onNote('ok', result.live ? 'CHANGED IN THE RUNNING SESSION' : row.session && row.light !== 'off' && row.light !== 'ended' ? 'SAVED — APPLIES WHEN IT IS NEXT AT REST OR RESTARTED' : 'SAVED FOR THE NEXT START');
      })
      .catch((err: Error) => onNote('fault', err.message));
  };
  return (
    <div className="cx-choices">
      <Segmented label="MODEL" value={row.agent.model as ModelChoice} options={MODEL_CHOICES} words={MODEL_LABEL} hint="AUTO is Fable while it is available, else Opus" onPick={(model) => choose({ model })} />
      <Segmented label="EFFORT" value={row.agent.effort as EffortChoice} options={EFFORT_CHOICES} words={EFFORT_LABEL} hint="how hard it thinks; AUTO follows the model" onPick={(effort) => choose({ effort })} />
    </div>
  );
}

/* ───────────────────────────── pull requests and CI ───────────────────────────── */

function Link({ api, url, children, title }: { api: Api; url: string; children: React.ReactNode; title: string }): React.JSX.Element {
  // A device follows the link itself; the desk asks main, which opens github.com pages and nothing else.
  if (isRemote()) return <a className="cx-link" href={url} target="_blank" rel="noreferrer noopener" title={title}>{children}</a>;
  return <button type="button" className="cx-link" title={title} onClick={() => { void api['console:openUrl'](url).catch(() => undefined); }}>{children}</button>;
}

const CHECK_WORD: Record<CheckState, string> = { passing: 'PASSING', failing: 'FAILING', running: 'RUNNING', none: 'NO CHECKS' };

export function CiCards({ api, ci, compact }: { api: Api; ci: CiSummary; compact?: boolean }): React.JSX.Element {
  return (
    <>
      {ci.prs.map((pr) => (
        <div key={`pr${pr.number}`} className={`cx-pr check-${pr.checks}`}>
          <div className="cx-pr-top">
            <Link api={api} url={pr.url} title="Open this pull request on GitHub">#{pr.number} {pr.title}</Link>
            <span className={`cx-chip wait-${pr.waiting.replace(/ /g, '-').toLowerCase()}`}>{pr.waiting}</span>
          </div>
          <div className="cx-pr-sub">{pr.branch}{pr.author ? ` · ${pr.author}` : ''}{pr.updatedAt ? ` · ${ago(Date.now() - Date.parse(pr.updatedAt))} AGO` : ''}</div>
          <div className="cx-bar" title={`${pr.passed} of ${pr.total} checks passed`} role="img" aria-label={`${pr.passed} of ${pr.total} checks passed`}>
            <span style={{ width: `${pr.total ? Math.round((pr.passed / pr.total) * 100) : 0}%` }} />
            <em>{pr.total ? `${pr.passed}/${pr.total} ${CHECK_WORD[pr.checks]}` : 'NO CHECKS'}</em>
          </div>
        </div>
      ))}
      {!compact && ci.runs.map((run) => (
        <div key={`run${run.id}`} className={`cx-run check-${run.state}`}>
          <span className="cx-led" aria-hidden="true" />
          <Link api={api} url={run.url} title="Open this workflow run on GitHub">{run.workflow}</Link>
          <span className="cx-run-title">{run.branch}{run.title ? ` · ${run.title}` : ''}</span>
          <span className="cx-run-when">{run.state === 'running' ? run.status.replace(/_/g, ' ').toUpperCase() : (run.conclusion || 'done').toUpperCase()}{run.createdAt ? ` · ${ago(Date.now() - Date.parse(run.createdAt))}` : ''}</span>
        </div>
      ))}
    </>
  );
}

export function CiPanel({ api, row }: { api: Api; row: Row }): React.JSX.Element {
  const [ci, setCi] = useState<CiSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const read = useCallback((force: boolean): void => {
    setLoading(true);
    api['console:ci'](row.agent.boardId, row.agent.nodeId, force)
      .then(setCi)
      .catch((err: Error) => setCi({ repo: null, fetchedAt: Date.now(), error: err.message, prs: [], runs: [] }))
      .finally(() => setLoading(false));
  }, [api, row.agent.boardId, row.agent.nodeId]);

  useEffect(() => {
    setCi(null);
    read(false);
    // A run in progress is worth watching; the PC caches a minute, so this is one `gh` call a minute at most.
    const timer = window.setInterval(() => { if (!document.hidden) read(false); }, 30_000);
    return () => window.clearInterval(timer);
  }, [read]);

  return (
    <div className="cx-panel">
      <div className="cx-panel-head">
        <span>{ci?.repo ?? 'PULL REQUESTS AND CI'}</span>
        <button type="button" className="cx-btn" disabled={loading} title="Read GitHub again now" onClick={() => read(true)}>{loading ? 'READING…' : 'REFRESH'}</button>
      </div>
      {!ci && <div className="cx-box dim">ASKING GITHUB…</div>}
      {ci?.error && <div className="cx-box warn">{ci.error}</div>}
      {ci && !ci.error && (
        <>
          <div className="cx-sub">OPEN PULL REQUESTS · {ci.prs.length}</div>
          {!ci.prs.length && <div className="cx-box dim">NONE OPEN.</div>}
          <CiCards api={api} ci={{ ...ci, runs: [] }} />
          <div className="cx-sub">RECENT WORKFLOW RUNS</div>
          {!ci.runs.length && <div className="cx-box dim">NO RUNS.</div>}
          <CiCards api={api} ci={{ ...ci, prs: [] }} />
        </>
      )}
    </div>
  );
}

/** Every agent's queue on one page: what is waiting for his review, and what is red. */
export function QueuePane({ api, rows, onOpen }: { api: Api; rows: Row[]; onOpen: (key: string) => void }): React.JSX.Element {
  const [all, setAll] = useState<Record<string, CiSummary>>({});
  const [left, setLeft] = useState(0);
  const targets = useMemo(() => {
    // One repository, one read: two agents on the same folder share it.
    const seen = new Set<string>();
    return rows.filter((r) => r.agent.resolves && r.agent.cwd && !seen.has(r.agent.cwd.toLowerCase()) && seen.add(r.agent.cwd.toLowerCase()));
  }, [rows]);
  const signature = targets.map((t) => t.key).join('|');

  const read = useCallback((force: boolean): void => {
    const queue = targets.slice();
    setLeft(queue.length);
    const worker = async (): Promise<void> => {
      for (;;) {
        const next = queue.shift();
        if (!next) return;
        try {
          const ci = await api['console:ci'](next.agent.boardId, next.agent.nodeId, force);
          setAll((map) => ({ ...map, [next.key]: ci }));
        } catch { /* that agent's card says nothing rather than something wrong */ }
        setLeft((n) => Math.max(0, n - 1));
      }
    };
    // Three at a time: twenty `gh` processes at once would be twenty GitHub requests at once.
    void Promise.all([worker(), worker(), worker()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, signature]);

  useEffect(() => { read(false); }, [read]);

  const cards = targets
    .map((row) => ({ row, ci: all[row.key] }))
    .filter((c): c is { row: Row; ci: CiSummary } => Boolean(c.ci) && !c.ci!.error && (c.ci!.prs.length > 0 || c.ci!.runs.some((r) => r.state !== 'passing')));
  const prs = cards.reduce((n, c) => n + c.ci.prs.length, 0);
  const red = cards.reduce((n, c) => n + c.ci.runs.filter((r) => r.state === 'failing').length, 0);
  const quiet = targets.filter((row) => all[row.key] && !cards.some((c) => c.row.key === row.key));

  return (
    <div className="cx-panel cx-queue">
      <div className="cx-panel-head">
        <span>REVIEW QUEUE · {prs} OPEN PULL REQUEST{prs === 1 ? '' : 'S'} · {red} FAILING RUN{red === 1 ? '' : 'S'}</span>
        <button type="button" className="cx-btn" disabled={left > 0} title="Read every repository again now" onClick={() => read(true)}>{left > 0 ? `READING ${left}…` : 'REFRESH'}</button>
      </div>
      {!cards.length && left === 0 && <div className="cx-box dim">NOTHING IS WAITING ON YOU: NO OPEN PULL REQUESTS AND NO FAILING OR RUNNING WORKFLOWS.</div>}
      <div className="cx-queue-grid">
        {cards.map(({ row, ci }) => (
          <section key={row.key} className="cx-queue-card">
            <button type="button" className="cx-queue-name" title="Open this agent" onClick={() => onOpen(row.key)}>{row.agent.name}<span>{ci.repo}</span></button>
            <CiCards api={api} ci={{ ...ci, runs: ci.runs.filter((r) => r.state !== 'passing').slice(0, 3) }} />
          </section>
        ))}
      </div>
      {quiet.length > 0 && (
        <div className="cx-sub">QUIET · {quiet.map((row) => `${row.agent.name}${all[row.key]?.error ? ` (${all[row.key]!.error})` : ''}`).join(' · ')}</div>
      )}
    </div>
  );
}

/* ───────────────────────────── the kit ───────────────────────────── */

export function KitPanel(props: { api: Api; row: Row; prefs: ConsolePrefs; running: boolean; onTerminal: () => void; onNote: (tone: 'ok' | 'fault', text: string) => void }): React.JSX.Element {
  const { api, row, onNote } = props;
  const [view, setView] = useState<LoadoutView | null>(null);
  useEffect(() => {
    setView(null);
    api['console:loadout'](row.agent.boardId, row.agent.nodeId).then(setView).catch((err: Error) => setView({ items: [], stacks: [], error: err.message }));
  }, [api, row.agent.boardId, row.agent.nodeId]);

  const mine = normaliseAgentPrefs(props.prefs.agents[agentKey(row.agent.boardId, row.agent.nodeId)]);
  const sessionId = row.session?.mode === 'embedded' && props.running ? row.session.id : null;
  const run = (command: string): void => {
    if (!sessionId) return;
    api['console:send'](sessionId, command)
      .then((result) => { if (result.ok) props.onTerminal(); else onNote('fault', result.error ?? 'NOT SENT'); })
      .catch((err: Error) => onNote('fault', err.message));
  };

  return (
    <div className="cx-panel">
      <div className="cx-panel-head"><span>KIT · WHAT THIS AGENT IS STARTED WITH</span></div>
      {view?.error && <div className="cx-box warn">{view.error}</div>}
      {!view && <div className="cx-box dim">READING THE KIT…</div>}
      {view && <div className="cx-sub">REPO STACKS: {view.stacks.length ? view.stacks.join(', ').toUpperCase() : 'NONE RECORDED'} · A CHANGE APPLIES AT THE NEXT START</div>}
      {view?.items.map((item) => {
        const on = loadoutOn(item, mine, view.stacks);
        return (
          <label key={item.id} className={`cx-kit${on ? ' on' : ''}${item.present ? '' : ' missing'}`}>
            <input
              type="checkbox" checked={on} disabled={!item.present}
              title={`Attach ${item.title} to this agent's next start`}
              onChange={(event) => {
                api['console:choose'](row.agent.boardId, row.agent.nodeId, { loadout: { [item.id]: event.target.checked } })
                  .then((r) => { if (!r.ok) onNote('fault', r.error ?? 'NOT SAVED'); })
                  .catch((err: Error) => onNote('fault', err.message));
              }}
            />
            <span className="cx-kit-text">
              <span className="cx-kit-title">{item.title}<em>{item.kind === 'prompt' ? 'KNOWLEDGE' : item.kind === 'plugin' ? 'SKILLS' : 'CONNECTOR'}</em></span>
              <span className="cx-kit-desc">{item.present ? item.description : `MISSING ON THIS MACHINE — loadout/${item.path}`}</span>
            </span>
          </label>
        );
      })}
      <div className="cx-sub">CONNECTORS AND ACCOUNT · CLAUDE CODE'S OWN SCREENS, IN THIS AGENT'S TERMINAL</div>
      <div className="cx-kit-actions">
        <button type="button" className="cx-btn" disabled={!sessionId} title="Open Claude Code's connector list in the terminal: add, sign in to, or switch off an MCP server" onClick={() => run('/mcp')}>CONNECTORS /MCP</button>
        <button type="button" className="cx-btn" disabled={!sessionId} title="Open Claude Code's plugin manager in the terminal" onClick={() => run('/plugin')}>PLUGINS</button>
        <button type="button" className="cx-btn" disabled={!sessionId} title="Show this session's model, account and usage in the terminal" onClick={() => run('/status')}>STATUS</button>
        <button type="button" className="cx-btn" disabled={!sessionId} title="Summarise the conversation so far to free up context" onClick={() => run('/compact')}>COMPACT</button>
      </div>
      {!sessionId && <div className="cx-box dim">START THE AGENT TO USE THESE: THEY ARE TYPED INTO ITS SESSION.</div>}
    </div>
  );
}

/* ───────────────────────────── a group chat ───────────────────────────── */

export function GroupPane(props: {
  api: Api; group: ConsoleGroup; rows: Row[]; onOpen: (key: string) => void; onEdit: () => void; onRemoved: () => void;
  onNote: (tone: 'ok' | 'fault', text: string) => void;
}): React.JSX.Element {
  const { api, group, rows } = props;
  const [posts, setPosts] = useState<GroupPost[]>([]);
  const box = useRef<HTMLDivElement | null>(null);
  const members = group.members.map((key) => rows.find((r) => r.key === key)).filter((r): r is Row => Boolean(r));

  useEffect(() => {
    setPosts([]);
    let live = true;
    api['console:groupFeed'](group.id).then((list) => { if (live) setPosts(list); }).catch((err: Error) => props.onNote('fault', err.message));
    const off = api.on('console:group', (post) => {
      if (post.groupId !== group.id) return;
      setPosts((list) => (list.some((p) => p.id === post.id) ? list : [...list, post]));
    });
    return () => { live = false; off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, group.id]);

  useEffect(() => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; }, [posts]);

  const send = async (text: string): Promise<boolean> => {
    try {
      const result = await api['console:groupPost'](group.id, text);
      if (!result.ok) { props.onNote('fault', result.error ?? 'NOT SENT'); return result.delivered > 0; }
      return true;
    } catch (err) { props.onNote('fault', (err as Error).message); return false; }
  };

  return (
    <>
      <div className="cx-head group">
        <div className="cx-head-text">
          <div className="cx-head-name"><span className="cx-desig">GROUP</span>{group.name}</div>
          <div className="cx-members">
            {members.map((row) => (
              <button type="button" key={row.key} className={`cx-member light-${row.light}`} title={`${row.agent.name} — ${LIGHT_WORD[row.light]}. Open its own tab.`} onClick={() => props.onOpen(row.key)}>
                <span className="cx-led" aria-hidden="true" />{row.agent.name}<em>{LIGHT_WORD[row.light]}</em>
              </button>
            ))}
          </div>
        </div>
        <div className="cx-head-actions">
          <button type="button" className="cx-btn" title="Change this group's name or members" onClick={props.onEdit}>EDIT</button>
          <button
            type="button" className="cx-btn danger" title="Remove this group from the console. Its posts stay on disk."
            onClick={() => { api['console:groupRemove'](group.id).then((r) => { if (r.ok) props.onRemoved(); else props.onNote('fault', r.error ?? 'NOT REMOVED'); }).catch((err: Error) => props.onNote('fault', err.message)); }}
          >REMOVE</button>
        </div>
      </div>
      <div className="cx-chat" ref={box}>
        {!posts.length && (
          <div className="cx-box dim">
            A MESSAGE HERE GOES TO EVERY MEMBER AT ONCE. EACH TAKES ITS OWN REPOSITORY'S PART AND ITS REPLY IS POSTED BACK HERE.<br />
            MEMBERS REACH EACH OTHER WITH THEIR agent_send TOOL (3 AN HOUR EACH WAY). ONE THAT IS NOT RUNNING IS STARTED.
          </div>
        )}
        {posts.map((post) => (post.from === 'skynet'
          ? <div key={post.id} className="cx-msg note warn">{post.text}</div>
          : (
            <div key={post.id} className={`cx-msg ${post.from === 'william' ? 'user' : 'assistant'}`}>
              <div className="cx-msg-head">{post.from === 'william' ? 'YOU → EVERYONE' : post.fromName}<span>{clock(post.at)}</span></div>
              <Prose text={post.text} />
            </div>
          )))}
        {members.some((m) => m.light === 'working' || m.light === 'starting') && (
          <div className="cx-msg note live">{members.filter((m) => m.light === 'working' || m.light === 'starting').map((m) => m.agent.name).join(', ')} WORKING…</div>
        )}
      </div>
      <Composer api={api} placeholder={`MESSAGE ALL ${members.length} MEMBERS OF ${group.name}`} sendLabel="SEND TO ALL" onSend={send} />
    </>
  );
}

/* ───────────────────────────── dialogs ───────────────────────────── */

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }): React.JSX.Element {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="cx-veil" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="cx-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="cx-panel-head"><span>{title}</span><button type="button" className="cx-btn" title="Close (Esc)" onClick={onClose}>CLOSE</button></div>
        {children}
      </div>
    </div>
  );
}

export function GroupDialog(props: { api: Api; rows: Row[]; group: ConsoleGroup | null; onClose: () => void; onSaved: (group: ConsoleGroup) => void }): React.JSX.Element {
  const [name, setName] = useState(props.group?.name ?? '');
  const [members, setMembers] = useState<string[]>(props.group?.members ?? []);
  const [error, setError] = useState<string | null>(null);
  const save = (): void => {
    props.api['console:groupSave']({ ...(props.group ? { id: props.group.id } : {}), name, members })
      .then((result) => { if (result.ok && result.group) props.onSaved(result.group); else setError(result.error ?? 'NOT SAVED'); })
      .catch((err: Error) => setError(err.message));
  };
  return (
    <Dialog title={props.group ? 'EDIT GROUP' : 'NEW GROUP CHAT'} onClose={props.onClose}>
      <input className="cx-input" value={name} maxLength={40} placeholder="GROUP NAME" aria-label="Group name" autoFocus onChange={(event) => setName(event.target.value)} />
      <div className="cx-sub">MEMBERS · {members.length} CHOSEN (2 TO 8)</div>
      <div className="cx-pick">
        {props.rows.filter((r) => r.agent.resolves).map((row) => (
          <label key={row.key} className={`cx-kit${members.includes(row.key) ? ' on' : ''}`}>
            <input
              type="checkbox" checked={members.includes(row.key)} title={`Add ${row.agent.name} to the group`}
              onChange={(event) => setMembers((list) => (event.target.checked ? [...list, row.key] : list.filter((k) => k !== row.key)))}
            />
            <span className="cx-kit-text"><span className="cx-kit-title">{row.agent.name}<em>{row.agent.boardName}</em></span><span className="cx-kit-desc">{row.agent.cwd}</span></span>
          </label>
        ))}
      </div>
      {error && <div className="cx-box fault" role="alert">{error}</div>}
      <div className="cx-kit-actions"><button type="button" className="cx-btn primary" disabled={!name.trim() || members.length < 2} title="Save this group" onClick={save}>SAVE GROUP</button></div>
    </Dialog>
  );
}

export function AddAgentDialog(props: { api: Api; onClose: () => void; onAdded: (key: string) => void }): React.JSX.Element {
  const [list, setList] = useState<AgentCandidate[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    props.api['console:candidates']().then(setList).catch((err: Error) => { setError(err.message); setList([]); });
  }, [props.api]);
  const shown = (list ?? []).filter((c) => c.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const add = (candidate: AgentCandidate): void => {
    props.api['console:addAgent'](candidate.path)
      .then((result) => { if (result.ok && result.boardId && result.nodeId) props.onAdded(agentKey(result.boardId, result.nodeId)); else setError(result.error ?? 'NOT ADDED'); })
      .catch((err: Error) => setError(err.message));
  };
  return (
    <Dialog title="ADD AN AGENT FOR A FOLDER" onClose={props.onClose}>
      <input className="cx-input" value={filter} placeholder="FILTER FOLDERS" aria-label="Filter folders" autoFocus onChange={(event) => setFilter(event.target.value)} />
      <div className="cx-sub">FOLDERS UNDER YOUR DEV ROOTS WITH NO AGENT YET · IT IS ADDED TO THE MAIN BOARD, WHERE CTRL+Z REMOVES IT</div>
      {!list && <div className="cx-box dim">READING THE DEV ROOTS…</div>}
      {list && !shown.length && <div className="cx-box dim">NO FOLDER MATCHES.</div>}
      <div className="cx-pick">
        {shown.map((candidate) => (
          <button type="button" key={candidate.path} className="cx-cand" title={`Add an agent bound to ${candidate.path}`} onClick={() => add(candidate)}>
            <span>{candidate.name}</span><em>{candidate.git ? 'GIT REPOSITORY' : 'FOLDER'}</em><span className="cx-kit-desc">{candidate.path}</span>
          </button>
        ))}
      </div>
      {error && <div className="cx-box fault" role="alert">{error}</div>}
    </Dialog>
  );
}
