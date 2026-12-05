import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { needsWilliam, type AgentStatus, type ConsoleAgent } from '@shared/agent-state.js';
import { EMPTY_PREFS, type AccessRequest, type ConsoleEnv, type ConsoleGroup, type ConsolePrefs } from '@shared/console.js';
import { FixPanel, LinkLight, RequestStrip } from './console/fix.js';
import type { SessionInfo } from '@shared/ipc.js';
import fontUrl from '../../../assets/fonts/DepartureMono-1.500/DepartureMono-Regular.woff2?url';
import {
  AddAgentDialog, ChatView, Choices, Composer, GroupDialog, GroupPane, KitPanel, QueuePane, TerminalView, pruneTerminals
} from './console/panes.js';
import { LIGHT_WORD, ago, buildRows, isCompact, isRemote, isRunning, liveId, type AgentView, type Row, type Selection } from './console/util.js';
import { WorkerBench, WorkerMarks } from './console/workers.js';
import { CiRail } from './console/ci-rail.js';
import { VaultMatrix } from './console/vault-matrix.js';
import { JarvisPane } from './console/jarvis-pane.js';
import { startVisibleInterval } from './useVisibleInterval.js';
import './console.css';

/**
 * The console: every agent as a tab, each in a terminal SkynetOS owns (docs/12-CONSOLE.md).
 *
 * The window that opens when SkynetOS starts, and the page a paired phone gets. A view over what
 * main pushes: the roster (the `agent.code` nodes on every board), the sessions that are running,
 * what each embedded session is doing, William's choices, and the group chats. It decides nothing:
 * starting, stopping, typing and answering are calls to main, which is where the rules are.
 *
 * The rail has three parts, top to bottom: the MAIN agent (JARVIS Prime unless he chose another),
 * drawn apart from the rest because it is the conversation about everything; the group chats; and
 * the other agents, each a sub-conversation about one repository.
 */

const VIEW_WORD: Record<AgentView, string> = { chat: 'CHAT', terminal: 'TERMINAL', kit: 'KIT', fix: 'FOLDERS · FIX' };

function Tab({ row, selected, index, now, asks, onPick }: { row: Row; selected: boolean; index: number | null; now: number; asks: number; onPick: () => void }): React.JSX.Element {
  const detail = (asks ? `ASKS YOU FOR ${asks === 1 ? 'ACCESS' : `${asks} THINGS`}` : null) ?? row.status?.detail ?? (row.light === 'done' ? row.status?.lastMessage : null) ?? (row.light === 'broken' ? row.agent.problem : null);
  return (
    <button
      type="button"
      className={`cx-tab light-${row.light}${selected ? ' selected' : ''}${row.status?.unread ? ' unread' : ''}${row.agent.main ? ' prime' : ''}${asks ? ' asks' : ''}`}
      onClick={onPick}
      title={`${row.agent.cwd ?? 'no directory'}${index !== null && index < 9 ? ` — Ctrl+${index + 1}` : ''}`}
      aria-current={selected}
    >
      <span className="cx-led" aria-hidden="true" />
      <span className="cx-tab-main">
        {row.agent.main && <span className="cx-prime-tag">PRIME · MAIN AGENT</span>}
        <span className="cx-tab-name">{row.agent.name}<WorkerMarks workers={row.status?.workers} /></span>
        <span className="cx-tab-sub">
          <span className="cx-tab-phase">{LIGHT_WORD[row.light]}</span>
          {row.status && row.light !== 'ended' && <span className="cx-tab-time">{ago(now - row.status.since)}</span>}
        </span>
        {detail && <span className="cx-tab-detail">{detail}</span>}
      </span>
      <span className="cx-tab-room">{row.agent.boardName}</span>
    </button>
  );
}

export function ConsoleApp(): React.JSX.Element {
  const api = window.skynet;
  const [roster, setRoster] = useState<ConsoleAgent[] | null>(null);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [statuses, setStatuses] = useState<AgentStatus[]>([]);
  const [prefs, setPrefs] = useState<ConsolePrefs>(EMPTY_PREFS);
  const [env, setEnv] = useState<ConsoleEnv | null>(null);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [views, setViews] = useState<Record<string, AgentView>>({});
  const [note, setNote] = useState<{ tone: 'ok' | 'fault'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [railOpen, setRailOpen] = useState(true);
  const [dialog, setDialog] = useState<{ kind: 'agent' } | { kind: 'group'; group: ConsoleGroup | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const composer = useRef<HTMLTextAreaElement | null>(null);
  const remote = isRemote();

  // The chrome font, loaded into this window's own document (as the hologram does).
  useEffect(() => {
    try {
      const font = new FontFace('Departure Mono', `url(${fontUrl})`);
      void font.load().then((f) => document.fonts.add(f)).catch(() => undefined);
    } catch { /* the fallback monospace is fine */ }
  }, []);

  const say = useCallback((tone: 'ok' | 'fault', text: string): void => {
    setNote({ tone, text });
    window.setTimeout(() => setNote((n) => (n?.text === text ? null : n)), 6000);
  }, []);

  const readRoster = useCallback((): void => {
    api['console:roster']()
      .then((list) => { setRoster(list); setRosterError(null); })
      .catch((err: Error) => setRosterError(err.message));
  }, [api]);

  useEffect(() => {
    readRoster();
    api['session:list']().then(setSessions).catch(() => undefined);
    api['console:status']().then(setStatuses).catch(() => undefined);
    api['console:prefs']().then(setPrefs).catch(() => undefined);
    api['console:env']().then(setEnv).catch(() => undefined);
    api['console:requests']().then(setRequests).catch(() => undefined);
    /*
     * Everything pushed while a device's link was down was missed. When it comes back (the page
     * woke up, or RECONNECT was pressed) read the whole picture again rather than trust what is on
     * screen. src/renderer/remote/shim.ts raises this; at the desk it never fires.
     */
    const onBack = (): void => {
      readRoster();
      api['session:list']().then(setSessions).catch(() => undefined);
      api['console:status']().then(setStatuses).catch(() => undefined);
      api['console:prefs']().then(setPrefs).catch(() => undefined);
      api['console:requests']().then(setRequests).catch(() => undefined);
    };
    window.addEventListener('skynet:reconnected', onBack);
    const offs = [
      api.on('console:requests', setRequests),
      api.on('sessions:changed', setSessions),
      api.on('console:status', setStatuses),
      // A choice changes what the roster says about an agent (its model, which one is main).
      api.on('console:prefs', (next) => { setPrefs(next); readRoster(); }),
      // JARVIS's "switch to the … agent": main names the tab, this window shows it.
      api.on('console:focus', ({ boardId, nodeId }) => { setSelection({ kind: 'agent', key: `${boardId}/${nodeId}` }); setRailOpen(false); }),
      // A board edit can add or rename an agent; the roster is cheap to read again.
      api.on('files:changed', () => readRoster())
    ];
    // The tabs' "how long" clock: display only, so it sleeps while the window is hidden and catches up
    // the moment it is seen (useVisibleInterval.ts; morning maintenance, 2026-12-05).
    const stopTick = startVisibleInterval(document, () => setNow(Date.now()), 1000);
    const onFocus = (): void => { readRoster(); api['console:env']().then(setEnv).catch(() => undefined); };
    window.addEventListener('focus', onFocus);
    return () => { offs.forEach((off) => off()); stopTick(); window.removeEventListener('focus', onFocus); window.removeEventListener('skynet:reconnected', onBack); };
  }, [api, readRoster]);

  const rows = useMemo(() => buildRows(roster ?? [], sessions, statuses), [roster, sessions, statuses]);
  const prime = rows.find((r) => r.agent.main) ?? null;
  const others = useMemo(() => rows.filter((r) => !r.agent.main), [rows]);
  /** Ctrl+1 is the main agent; the rest follow in rail order. */
  const ordered = useMemo(() => (prime ? [prime, ...others] : others), [prime, others]);

  useEffect(() => { pruneTerminals(new Set(sessions.map((s) => s.id))); }, [sessions]);

  // Something is always selected once there is a roster: the main agent, else the first row.
  useEffect(() => {
    if (selection?.kind === 'queue' || selection?.kind === 'jarvis') return;
    if (selection?.kind === 'agent' && rows.some((r) => r.key === selection.key)) return;
    if (selection?.kind === 'group' && prefs.groups.some((g) => g.id === selection.id)) return;
    const first = prime ?? rows[0];
    if (first) setSelection({ kind: 'agent', key: first.key });
  }, [rows, prime, prefs.groups, selection]);

  const current = selection?.kind === 'agent' ? rows.find((r) => r.key === selection.key) ?? null : null;
  const group = selection?.kind === 'group' ? prefs.groups.find((g) => g.id === selection.id) ?? null : null;
  const sessionId = liveId(current);
  const running = current ? isRunning(current) : false;
  // A phone reads a conversation better than a terminal; the desk has room for the real thing.
  const view: AgentView = current ? (views[current.key] ?? (isCompact() ? 'chat' : 'terminal')) : 'chat';
  const setView = (next: AgentView): void => { if (current) setViews((v) => ({ ...v, [current.key]: next })); };

  // Looking at a tab is what reads it: a DONE that lands while it is open is seen at once.
  useEffect(() => {
    if (sessionId && current?.status?.unread && document.hasFocus()) void api['console:seen'](sessionId).catch(() => undefined);
  }, [api, sessionId, current?.status?.unread, current?.status?.phase]);

  const pick = (next: Selection): void => {
    setSelection(next);
    if (isCompact()) setRailOpen(false);
  };

  const start = useCallback(async (row: Row, options: { fresh?: boolean; prompt?: string } = {}): Promise<boolean> => {
    setBusy(true);
    try {
      const result = await api['console:start'](row.agent.boardId, row.agent.nodeId, options);
      if (result.ok) say('ok', result.note ?? 'STARTED'); else say('fault', result.error);
      return result.ok;
    } catch (err) {
      say('fault', (err as Error).message);
      return false;
    } finally { setBusy(false); }
  }, [api, say]);

  const stop = useCallback((row: Row): void => {
    if (!row.session) return;
    api['session:stop'](row.session.id)
      .then((result) => { if (!result.ok) say('fault', result.error ?? 'COULD NOT STOP IT'); })
      .catch((err: Error) => say('fault', err.message));
  }, [api, say]);

  const send = useCallback(async (text: string): Promise<boolean> => {
    if (!current) return false;
    if (sessionId && running) {
      try {
        const result = await api['console:send'](sessionId, text);
        if (!result.ok) say('fault', result.error ?? 'NOT SENT');
        return result.ok;
      } catch (err) { say('fault', (err as Error).message); return false; }
    }
    // Not running: the prompt is the task it opens holding.
    return start(current, { prompt: text });
  }, [api, current, running, say, sessionId, start]);

  const key = useCallback((data: string): void => {
    if (sessionId) void api['console:write'](sessionId, data).catch(() => undefined);
  }, [api, sessionId]);

  // Ctrl+1…9 picks a tab, Alt+↑/↓ walks them, Ctrl+L goes to the prompt box.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (dialog) return;
      if (event.ctrlKey && !event.altKey && /^[1-9]$/.test(event.key)) {
        const row = ordered[Number(event.key) - 1];
        if (row) { event.preventDefault(); setSelection({ kind: 'agent', key: row.key }); }
        return;
      }
      if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const index = ordered.findIndex((r) => selection?.kind === 'agent' && r.key === selection.key);
        const next = ordered[(index + (event.key === 'ArrowDown' ? 1 : ordered.length - 1)) % Math.max(1, ordered.length)];
        if (next) setSelection({ kind: 'agent', key: next.key });
        return;
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'l') { event.preventDefault(); composer.current?.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dialog, ordered, selection]);

  const counts = useMemo(() => {
    let needs = 0, working = 0, done = 0;
    for (const row of rows) {
      if ((row.status && needsWilliam(row.status)) || requests.some((r) => r.agentKey === row.key)) needs++;
      else if (row.light === 'working' || row.light === 'starting') working++;
      else if (row.light === 'done' && row.status?.unread) done++;
    }
    return { needs, working, done };
  }, [rows, requests]);

  useEffect(() => { document.title = counts.needs ? `(${counts.needs}) SkynetOS` : 'SkynetOS'; }, [counts.needs]);

  return (
    <div className={`cx-root${railOpen ? ' rail-open' : ' rail-closed'}`}>
      <header className="cx-top">
        <button type="button" className="cx-btn cx-rail-toggle" onClick={() => setRailOpen((v) => !v)} title="Show or hide the agent list" aria-label="Agents">≡</button>
        <div className="cx-brand">SKYNET<span>//</span>CONSOLE</div>
        <div className="cx-counts" role="status">
          <span className={`cx-count needs${counts.needs ? ' on' : ''}`} title="Agents waiting on you">{counts.needs} NEED YOU</span>
          <span className={`cx-count working${counts.working ? ' on' : ''}`} title="Agents working now">{counts.working} WORKING</span>
          <span className={`cx-count done${counts.done ? ' on' : ''}`} title="Finished, not looked at yet">{counts.done} DONE</span>
          {env?.elevated && <span className="cx-count admin on" title="SkynetOS is running as administrator, so every agent started here is too">ADMIN</span>}
        </div>
        <div className="cx-top-actions">
          <LinkLight />
          <button type="button" className={`cx-btn${selection?.kind === 'queue' ? ' active' : ''}`} title="Every agent's open pull requests and CI runs" onClick={() => pick({ kind: 'queue' })}>QUEUE</button>
          {!remote && (
            <>
              <button type="button" className="cx-btn" title="Open the JARVIS Voice window" onClick={() => { void api['hologram:open']().catch((e: Error) => say('fault', e.message)); }}>JARVIS</button>
              <button type="button" className="cx-btn" title="Open the board" onClick={() => { void api['console:showBoard']().catch((e: Error) => say('fault', e.message)); }}>BOARD</button>
            </>
          )}
        </div>
      </header>

      <div className="cx-body">
        <nav className="cx-rail" aria-label="Agents">
          {rosterError && <div className="cx-box fault" role="alert">COULD NOT READ THE BOARDS<br />{rosterError}</div>}
          {!roster && !rosterError && <div className="cx-box dim">READING THE BOARDS…</div>}
          {prime && <Tab row={prime} selected={selection?.kind === 'agent' && selection.key === prime.key} index={0} now={now} asks={requests.filter((r) => r.agentKey === prime.key).length} onPick={() => pick({ kind: 'agent', key: prime.key })} />}
          {/* JARVIS Voice is not a Claude Code session: what it can show is its conversation, read-only, at the PC only (docs/07). */}
          {!remote && (
            <button
              type="button" className={`cx-tab jarvis${selection?.kind === 'jarvis' ? ' selected' : ''}`}
              title="JARVIS Voice's conversation: what you said and what it answered. Read-only; speak to it through the JARVIS window"
              onClick={() => pick({ kind: 'jarvis' })}
            >
              <span className="cx-led light-off" aria-hidden="true" />
              <span className="cx-tab-main">
                <span className="cx-tab-name">JARVIS VOICE</span>
                <span className="cx-tab-sub"><span className="cx-tab-phase">CONVERSATION · READ-ONLY</span></span>
              </span>
            </button>
          )}

          <div className="cx-rail-head">
            <span>GROUP CHATS</span>
            <button type="button" className="cx-btn tiny" title="New group chat: several agents in one conversation" aria-label="New group chat" onClick={() => setDialog({ kind: 'group', group: null })}>+</button>
          </div>
          {!prefs.groups.length && <div className="cx-rail-empty">NONE YET. PUT TWO OR MORE AGENTS IN ONE CONVERSATION.</div>}
          {prefs.groups.map((g) => {
            const members = g.members.map((k) => rows.find((r) => r.key === k)).filter((r): r is Row => Boolean(r));
            return (
              <button
                type="button" key={g.id} className={`cx-tab group${selection?.kind === 'group' && selection.id === g.id ? ' selected' : ''}`}
                title={`Group chat with ${members.map((m) => m.agent.name).join(', ')}`} onClick={() => pick({ kind: 'group', id: g.id })}
              >
                <span className="cx-group-leds" aria-hidden="true">{members.slice(0, 4).map((m) => <span key={m.key} className={`cx-led light-${m.light}`} />)}</span>
                <span className="cx-tab-main">
                  <span className="cx-tab-name">{g.name}</span>
                  <span className="cx-tab-sub"><span className="cx-tab-phase">{members.length} AGENTS</span></span>
                </span>
              </button>
            );
          })}

          <div className="cx-rail-head">
            <span>AGENTS</span>
            <button type="button" className="cx-btn tiny" title="Add an agent for a folder under your dev roots" aria-label="Add an agent" onClick={() => setDialog({ kind: 'agent' })}>+</button>
          </div>
          {roster && rows.length === 0 && <div className="cx-rail-empty">NO AGENTS ON ANY BOARD. ADD ONE WITH +.</div>}
          {others.map((row, i) => (
            <Tab key={row.key} row={row} selected={selection?.kind === 'agent' && selection.key === row.key} index={prime ? i + 1 : i} now={now} asks={requests.filter((r) => r.agentKey === row.key).length} onPick={() => pick({ kind: 'agent', key: row.key })} />
          ))}
          {env && <div className="cx-rail-foot">{env.host.toUpperCase()} · V{env.version}{env.elevated ? ' · ADMIN' : env.elevated === false ? ' · NOT ELEVATED' : ''}{remote ? ' · REMOTE' : ''}</div>}
        </nav>

        <main className={`cx-main${current?.agent.main ? ' prime' : ''}`}>
          {note && <div className={`cx-note ${note.tone}`} role={note.tone === 'fault' ? 'alert' : 'status'}>{note.text}</div>}
          {selection?.kind === 'queue' && <QueuePane api={api} rows={rows} onOpen={(k) => pick({ kind: 'agent', key: k })} />}
          {selection?.kind === 'jarvis' && <JarvisPane api={api} compact={isCompact()} />}
          {group && (
            <GroupPane
              api={api} group={group} rows={rows} onNote={say}
              onOpen={(k) => pick({ kind: 'agent', key: k })}
              onEdit={() => setDialog({ kind: 'group', group })}
              onRemoved={() => setSelection(null)}
            />
          )}
          {!current && !group && selection?.kind !== 'queue' && selection?.kind !== 'jarvis' && <div className="cx-empty">SELECT AN AGENT</div>}
          {current && (
            <>
              <div className={`cx-head light-${current.light}`}>
                <span className="cx-led" aria-hidden="true" />
                <div className="cx-head-text">
                  <div className="cx-head-name">
                    {current.agent.main ? <span className="cx-desig">PRIME</span> : current.agent.designator ? <span className="cx-desig">{current.agent.designator}</span> : null}
                    {current.agent.name}
                    <span className="cx-head-phase">{LIGHT_WORD[current.light]}</span>
                  </div>
                  <div className="cx-head-sub">
                    {current.agent.cwd ?? 'NO DIRECTORY SET'}
                    {current.status?.tool && current.light === 'working' ? ` · ${current.status.tool.toUpperCase()}` : ''}
                    {current.status?.detail ? ` · ${current.status.detail}` : ''}
                  </div>
                </div>
                <div className="cx-head-actions">
                  {!current.agent.main && (
                    <button
                      type="button" className="cx-btn" title="Make this the main agent: the conversation drawn above the rest"
                      onClick={() => { api['console:setMain'](current.agent.boardId, current.agent.nodeId).then((r) => { if (!r.ok) say('fault', r.error ?? 'NOT SAVED'); }).catch((e: Error) => say('fault', e.message)); }}
                    >MAKE MAIN</button>
                  )}
                  {running
                    ? <button type="button" className="cx-btn danger" onClick={() => stop(current)} title="Close this session. The conversation is kept and resumes next time.">STOP</button>
                    : <button type="button" className="cx-btn primary" disabled={busy || !current.agent.resolves} onClick={() => { void start(current); }} title="Open this agent's own conversation">START</button>}
                  <button type="button" className="cx-btn" disabled={busy || !current.agent.resolves} onClick={() => { void start(current, { fresh: true }); }} title="Start a brand-new conversation for this agent">NEW</button>
                </div>
              </div>

              <div className="cx-bar-row">
                <div className="cx-views" role="tablist" aria-label="View">
                  {(Object.keys(VIEW_WORD) as AgentView[]).map((v) => (
                    <button type="button" key={v} role="tab" aria-selected={view === v} className={`cx-view${view === v ? ' on' : ''}`} title={`Show ${VIEW_WORD[v]}`} onClick={() => setView(v)}>{VIEW_WORD[v]}</button>
                  ))}
                </div>
                <Choices api={api} row={current} onNote={say} />
              </div>

              {/* Its subagents at work, one bot each, while there are any (console/workers.tsx). */}
              {current.light !== 'broken' && <WorkerBench workers={current.status?.workers} />}

              {/* The stage, and on its right edge the test bar and the repo's PR queue (console/ci-rail.tsx), which tuck away when nothing runs. */}
              <div className="cx-stage-row">
              <div className="cx-stage-wrap">
                {(current.light === 'broken' || view === 'fix') && (
                  <FixPanel
                    api={api} row={current} busy={busy} onNote={say}
                    requests={requests.filter((r) => r.agentKey === current.key)}
                    onStart={(options) => start(current, options)} onStop={() => stop(current)} onKey={key} onSend={send}
                    onView={(v) => setView(v)}
                  />
                )}
                {current.light !== 'broken' && view === 'chat' && (
                  <div className="cx-chat-col">
                    <ChatView api={api} row={current} />
                    {/* An agent in an Obsidian vault: its notes and their links as a turning cloud (console/vault-matrix.tsx; nothing for any other agent). */}
                    <VaultMatrix api={api} row={current} compact={isCompact()} />
                  </div>
                )}
                {current.light !== 'broken' && view === 'terminal' && (sessionId
                  ? <TerminalView api={api} sessionId={sessionId} />
                  : (
                    <div className="cx-idle">
                      {current.light === 'external'
                        ? <div className="cx-box warn">RUNNING IN ITS OWN TERMINAL WINDOW<br />THE CONSOLE CAN SHOW AND DRIVE ONLY SESSIONS IT STARTED. STOP IT, THEN START IT HERE.</div>
                        : <div className="cx-box dim">{current.session?.error ? <>LAST START FAILED<br />{current.session.error}<br /><br /></> : null}NOT RUNNING<br />START IT, OR TYPE A TASK BELOW AND SEND: IT OPENS ALREADY HOLDING IT.</div>}
                    </div>
                  ))}
                {current.light !== 'broken' && view === 'kit' && <KitPanel api={api} row={current} prefs={prefs} running={running} onTerminal={() => setView('terminal')} onNote={say} />}
              </div>
              {current.light !== 'broken' && <CiRail api={api} row={current} compact={isCompact()} />}
              </div>

              <RequestStrip
                api={api} onNote={say}
                requests={requests.filter((r) => r.agentKey === current.key)}
                onConnectors={() => { if (sessionId) { void api['console:send'](sessionId, '/mcp').catch(() => undefined); setView('terminal'); } else say('fault', 'START THE AGENT FIRST: CONNECTORS ARE SET UP IN ITS SESSION'); }}
              />

              {sessionId && current.status?.phase === 'needs-input' && (
                <div className="cx-answer" role="group" aria-label="Answer the prompt">
                  <span className="cx-answer-label">{current.status.detail ?? 'WAITING FOR YOU'}</span>
                  {view !== 'terminal' && <button type="button" className="cx-btn" onClick={() => setView('terminal')} title="See the question as the agent asked it">SEE IT</button>}
                  <button type="button" className="cx-btn" onClick={() => key('\x1b[A')} title="Move the highlight up (the Up arrow)" aria-label="Up">↑</button>
                  <button type="button" className="cx-btn" onClick={() => key('\x1b[B')} title="Move the highlight down (the Down arrow)" aria-label="Down">↓</button>
                  <button type="button" className="cx-btn primary" onClick={() => key('\r')} title="Accept the highlighted choice (Enter)">ACCEPT</button>
                  <button type="button" className="cx-btn" onClick={() => key('1')} title="Press 1: the prompt's first choice">1</button>
                  <button type="button" className="cx-btn" onClick={() => key('2')} title="Press 2: the prompt's second choice">2</button>
                  <button type="button" className="cx-btn" onClick={() => key('3')} title="Press 3: the prompt's third choice">3</button>
                  <button type="button" className="cx-btn danger" onClick={() => key('\x1b')} title="Decline (Esc)">DECLINE</button>
                </div>
              )}

              <Composer
                api={api}
                inputRef={composer}
                disabled={!current.agent.resolves || current.light === 'external'}
                placeholder={isCompact()
                  ? (running && sessionId ? `MESSAGE ${current.agent.name}` : `A TASK FOR ${current.agent.name}`)
                  : running && sessionId ? `MESSAGE ${current.agent.name}  ·  ENTER SENDS, SHIFT+ENTER FOR A NEW LINE  ·  DROP OR PASTE FILES` : `A TASK FOR ${current.agent.name}  ·  ENTER STARTS IT`}
                sendLabel={running && sessionId ? 'SEND' : 'START'}
                onSend={send}
                side={sessionId && running && current.light === 'working'
                  ? <button type="button" className="cx-btn warn" onClick={() => key('\x1b')} title="Interrupt the turn (Esc)">INTERRUPT</button>
                  : null}
              />
            </>
          )}
        </main>
      </div>

      {dialog?.kind === 'group' && (
        <GroupDialog api={api} rows={rows} group={dialog.group} onClose={() => setDialog(null)} onSaved={(g) => { setDialog(null); setSelection({ kind: 'group', id: g.id }); }} />
      )}
      {dialog?.kind === 'agent' && (
        <AddAgentDialog api={api} onClose={() => setDialog(null)} onAdded={(k) => { setDialog(null); readRoster(); setSelection({ kind: 'agent', key: k }); }} />
      )}
    </div>
  );
}
