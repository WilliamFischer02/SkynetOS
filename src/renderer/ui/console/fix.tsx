import { useCallback, useEffect, useState } from 'react';
import { WHAT_IS_WRONG, diagnose, type AccessRequest, type FolderChange, type FolderListing } from '@shared/console.js';
import type { SkynetBridge } from '@shared/ipc.js';
import { ago, isRemote, isRunning, liveId, type Row } from './util.js';

/**
 * Getting an agent unstuck (docs/12-CONSOLE.md § Folders, § Asking for access, § The link).
 *
 * William, 2026-11-28: "several are returning with a message that says the agent couldn't access a
 * given directory and that is hard blocking me … we need to ensure some kind of smart system
 * exists which can allow me to get agents unstuck … a way for these agents to request and prompt
 * me to setup these connections … a connection refresh button in the console."
 *
 * Three things here: the FOLDERS · FIX view (why this agent is not getting anywhere, where it
 * works on this machine, and the levers that move it); the strip of what an agent has asked him
 * for, with the buttons that grant it; and the light that says whether a device is still
 * connected to the PC, with the button that reconnects.
 */

type Api = SkynetBridge;
type Note = (tone: 'ok' | 'fault', text: string) => void;

/* ───────────────────────────── the link ───────────────────────────── */

interface Link { state: string; reconnect: () => void; onState: (listener: () => void) => () => void }

function link(): Link | null {
  return (window as unknown as { skynetLink?: Link }).skynetLink ?? null;
}

/** On a device: is the page still talking to the PC, and a button to make it so. Nothing at the desk. */
export function LinkLight(): React.JSX.Element | null {
  const client = link();
  const [state, setState] = useState(client?.state ?? 'connected');
  useEffect(() => (client ? client.onState(() => setState(client.state)) : undefined), [client]);
  if (!client || !isRemote()) return null;
  const up = state === 'connected';
  return (
    <button
      type="button"
      className={`cx-btn cx-link-light ${up ? 'up' : state === 'connecting' ? 'trying' : 'down'}`}
      title={up ? 'Connected to the PC. Press to drop the connection and make a new one.' : 'Not connected to the PC. Press to reconnect now.'}
      aria-label={up ? 'Connected. Reconnect' : 'Disconnected. Reconnect now'}
      onClick={() => client.reconnect()}
    >
      <span className="cx-led" aria-hidden="true" />{up ? 'LINK' : state === 'connecting' ? 'LINKING' : 'RECONNECT'}
    </button>
  );
}

/* ───────────────────────────── what an agent has asked for ───────────────────────────── */

const KIND_WORD: Record<AccessRequest['kind'], string> = { folder: 'A FOLDER', connector: 'A CONNECTOR', permission: 'A PERMISSION', other: 'SOMETHING' };

export function RequestStrip(props: { api: Api; requests: AccessRequest[]; onNote: Note; onConnectors: () => void }): React.JSX.Element | null {
  const { api, requests, onNote } = props;
  if (!requests.length) return null;
  const answer = (request: AccessRequest, grant: boolean): void => {
    api['console:answerRequest'](request.id, grant)
      .then((result) => { if (!result.ok) onNote('fault', result.error ?? 'NOT ANSWERED'); else onNote('ok', grant ? 'GRANTED — THE AGENT HAS BEEN TOLD' : 'DECLINED — THE AGENT HAS BEEN TOLD'); })
      .catch((err: Error) => onNote('fault', err.message));
  };
  return (
    <div className="cx-requests" role="group" aria-label="Requests from this agent">
      {requests.map((request) => (
        <div key={request.id} className="cx-request">
          <div className="cx-request-text">
            <span className="cx-request-kind">ASKS FOR {KIND_WORD[request.kind]} · {ago(Date.now() - request.at)} AGO</span>
            <span className="cx-request-what">{request.what}</span>
            {request.why && <span className="cx-request-why">{request.why}</span>}
          </div>
          <div className="cx-request-actions">
            {request.kind === 'folder' && (
              <button type="button" className="cx-btn primary" title="Let this agent use that folder on this machine. If it is at rest it is restarted with it, on the same conversation." onClick={() => answer(request, true)}>GRANT FOLDER</button>
            )}
            {request.kind === 'connector' && (
              <button type="button" className="cx-btn" title="Open Claude Code's connector list in this agent's terminal to add it or sign in" onClick={props.onConnectors}>OPEN CONNECTORS</button>
            )}
            {request.kind !== 'folder' && (
              <button type="button" className="cx-btn primary" title="Tell the agent you have set this up, so it tries again" onClick={() => answer(request, true)}>IT IS SET UP</button>
            )}
            <button type="button" className="cx-btn danger" title="Tell the agent no, so it stops waiting" onClick={() => answer(request, false)}>DECLINE</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ───────────────────────────── choosing a folder ───────────────────────────── */

export function FolderDialog(props: { api: Api; title: string; start: string | null; onClose: () => void; onPick: (path: string) => void }): React.JSX.Element {
  const { api } = props;
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [typed, setTyped] = useState(props.start ?? '');
  const go = useCallback((path: string | null): void => {
    api['console:browse'](path)
      .then((next) => { setListing(next); if (next.path) setTyped(next.path); })
      .catch((err: Error) => setListing({ path, parent: null, dirs: [], error: err.message }));
  }, [api]);
  useEffect(() => { go(null); }, [go]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.stopPropagation(); props.onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [props]);

  return (
    <div className="cx-veil" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
      <div className="cx-dialog" role="dialog" aria-modal="true" aria-label={props.title}>
        <div className="cx-panel-head"><span>{props.title}</span><button type="button" className="cx-btn" title="Close (Esc)" onClick={props.onClose}>CLOSE</button></div>
        <div className="cx-folder-row">
          <input className="cx-input" value={typed} placeholder="C:/dev/…  (A FOLDER ON THE PC)" aria-label="Folder path on the PC" onChange={(event) => setTyped(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && typed.trim()) props.onPick(typed.trim()); }} />
          <button type="button" className="cx-btn primary" disabled={!typed.trim()} title="Use the folder in the box" onClick={() => props.onPick(typed.trim())}>USE THIS</button>
        </div>
        <div className="cx-sub">{listing?.path ? `INSIDE ${listing.path}` : 'YOUR DEV ROOTS AND PROFILE · OR TYPE ANY PATH ABOVE'}</div>
        {listing?.error && <div className="cx-box warn">{listing.error}</div>}
        {!listing && <div className="cx-box dim">READING THE PC…</div>}
        <div className="cx-pick">
          {listing && (listing.path !== null) && (
            <button type="button" className="cx-cand" title="Go up one folder" onClick={() => go(listing.parent)}><span>‥ UP</span><em>{listing.parent ?? 'ALL ROOTS'}</em></button>
          )}
          {listing?.dirs.map((dir) => (
            <button type="button" key={dir.path} className="cx-cand" title={`Open ${dir.path}`} onClick={() => go(dir.path)}>
              <span>{dir.name}</span><em>{dir.git ? 'GIT REPOSITORY' : 'FOLDER'}</em>
            </button>
          ))}
          {listing && !listing.dirs.length && !listing.error && <div className="cx-box dim">NO FOLDERS INSIDE.</div>}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── the FOLDERS · FIX view ───────────────────────────── */

export function FixPanel(props: {
  api: Api; row: Row; requests: AccessRequest[]; busy: boolean; onNote: Note;
  onStart: (options?: { fresh?: boolean; prompt?: string }) => Promise<boolean>;
  onStop: () => void;
  onKey: (data: string) => void;
  onSend: (text: string) => Promise<boolean>;
  onView: (view: 'terminal' | 'kit' | 'chat') => void;
}): React.JSX.Element {
  const { api, row, onNote } = props;
  const [picking, setPicking] = useState<'cwd' | 'extra' | null>(null);
  const agent = row.agent;
  const running = isRunning(row);
  const sessionId = liveId(row);

  const problems = diagnose({
    resolves: agent.resolves,
    problem: agent.problem,
    phase: row.status?.phase ?? null,
    detail: row.status?.detail ?? null,
    error: row.session?.state === 'error' ? (row.session.error ?? 'IT DID NOT START') : null,
    outsideRoots: agent.outsideRoots,
    openRequests: props.requests.length
  });

  const setFolders = (change: FolderChange, done: string): void => {
    api['console:setFolders'](agent.boardId, agent.nodeId, change)
      .then((result) => {
        if (!result.ok) onNote('fault', result.error ?? 'NOT SAVED');
        else onNote('ok', result.restart ? `${done} — RESTART THE AGENT TO MOVE IT` : done);
      })
      .catch((err: Error) => onNote('fault', err.message));
  };

  const restart = (): void => {
    onNote('ok', 'RESTARTING — SAME CONVERSATION');
    api['console:restart'](agent.boardId, agent.nodeId)
      .then((result) => { if (!result.ok) onNote('fault', result.error ?? 'IT DID NOT RESTART'); })
      .catch((err: Error) => onNote('fault', err.message));
  };

  return (
    <div className="cx-panel">
      <div className="cx-panel-head"><span>FOLDERS · FIX</span></div>

      {problems.length === 0
        ? <div className="cx-box dim">NOTHING IS IN ITS WAY THAT THE CONSOLE CAN SEE.{running ? '' : ' IT IS NOT RUNNING: START IT, OR SEND IT A TASK.'}</div>
        : problems.map((p, i) => <div key={i} className={`cx-box ${p.fix === 'folder' || p.fix === 'restart' || p.fix === 'interrupt' ? 'fault' : 'warn'}`} role="alert">{p.problem}</div>)}

      <div className="cx-sub">WHERE IT WORKS ON THIS MACHINE</div>
      <div className={`cx-folder${agent.resolves ? '' : ' missing'}`}>
        <span className="cx-folder-path">{agent.cwd ?? 'NO FOLDER SET'}</span>
        <span className="cx-folder-note">
          {agent.moved ? `SET HERE · THE BOARD SAYS ${agent.boardCwd ?? 'NOTHING'}` : 'AS THE BOARD SAYS'}
          {agent.resolves ? '' : ' · NOT ON THIS MACHINE'}
          {agent.outsideRoots ? ' · OUTSIDE YOUR DEV ROOTS' : ''}
        </span>
        <span className="cx-kit-actions">
          <button type="button" className="cx-btn primary" title="Choose the folder this agent works in on this machine. The board is not changed." onClick={() => setPicking('cwd')}>CHANGE FOLDER</button>
          {agent.moved && <button type="button" className="cx-btn" title="Go back to the folder the board names" onClick={() => setFolders({ cwd: null }, 'BACK TO THE BOARD’S FOLDER')}>USE THE BOARD’S</button>}
        </span>
      </div>

      <div className="cx-sub">EXTRA FOLDERS IT MAY USE HERE · {agent.extraDirs.length}</div>
      {agent.extraDirs.map((dir) => (
        <div key={dir} className="cx-folder">
          <span className="cx-folder-path">{dir}</span>
          <span className="cx-kit-actions">
            <button type="button" className="cx-btn" title="Stop granting this folder at the next start" onClick={() => setFolders({ addDirs: agent.extraDirs.filter((d) => d !== dir) }, 'REMOVED — APPLIES AT THE NEXT START')}>REMOVE</button>
          </span>
        </div>
      ))}
      <div className="cx-kit-actions">
        <button type="button" className="cx-btn" title="Let this agent read and write another folder on this machine" onClick={() => setPicking('extra')}>ADD A FOLDER</button>
      </div>

      <div className="cx-sub">GET IT MOVING</div>
      <div className="cx-kit-actions">
        {!running && <button type="button" className="cx-btn primary" disabled={props.busy || !agent.resolves} title="Open this agent's own conversation" onClick={() => { void props.onStart(); }}>START</button>}
        {running && sessionId && <button type="button" className="cx-btn warn" title="Interrupt the turn in flight (Esc). The conversation is kept." onClick={() => props.onKey('\x1b')}>INTERRUPT</button>}
        {running && <button type="button" className="cx-btn" disabled={props.busy} title="Close the session and open it again on the same conversation: picks up a new folder, model or kit" onClick={restart}>RESTART</button>}
        <button type="button" className="cx-btn" disabled={props.busy || !agent.resolves} title="Start over with an empty conversation. The old one is kept by Claude Code." onClick={() => { void props.onStart({ fresh: true }); }}>NEW CONVERSATION</button>
        {running && sessionId && <button type="button" className="cx-btn" title="Ask the agent what it is blocked on and have it request what it needs" onClick={() => { void props.onSend(WHAT_IS_WRONG).then((ok) => { if (ok) props.onView('chat'); }); }}>ASK WHAT IS WRONG</button>}
        {running && sessionId && <button type="button" className="cx-btn" title="Summarise the conversation to free up context: helps when it has grown slow or forgetful" onClick={() => { void props.onSend('/compact'); }}>COMPACT</button>}
        {running && sessionId && <button type="button" className="cx-btn" title="See exactly what the session is showing, including any question Claude Code is asking" onClick={() => props.onView('terminal')}>SEE THE TERMINAL</button>}
        <button type="button" className="cx-btn" title="Connectors, plugins and the kit this agent starts with" onClick={() => props.onView('kit')}>CONNECTORS AND KIT</button>
      </div>
      <div className="cx-box dim">
        A FOLDER SET HERE IS THIS MACHINE’S OWN: THE BOARD, WHICH YOUR OTHER PC SHARES, IS NOT CHANGED.<br />
        AN AGENT THAT LACKS A FOLDER, A CONNECTOR OR A PERMISSION CAN ASK FOR IT; ITS REQUEST SHOWS ABOVE THE PROMPT BOX.
      </div>

      {picking && (
        <FolderDialog
          api={api}
          title={picking === 'cwd' ? `WHERE ${agent.name} WORKS` : `A FOLDER FOR ${agent.name}`}
          start={picking === 'cwd' ? agent.cwd : null}
          onClose={() => setPicking(null)}
          onPick={(path) => {
            setPicking(null);
            if (picking === 'cwd') setFolders({ cwd: path }, 'FOLDER SET');
            else setFolders({ addDirs: [...agent.extraDirs, path] }, 'FOLDER ADDED');
          }}
        />
      )}
    </div>
  );
}
