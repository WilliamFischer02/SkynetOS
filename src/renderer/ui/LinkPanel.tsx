import { useCallback, useEffect, useState } from 'react';
import { peerLine, type LinkStatusView, type LinkView } from '@shared/link.js';
import { confirmIfArmed } from './armedConfirm.js';
import { useVisibleInterval } from './useVisibleInterval.js';
import './look.css';
import './link.css';

/**
 * LINK: two machines, one SkynetOS (docs/15-LINK.md). The PC is the primary, the globe; the laptop
 * is the satellite, the moon. This is where a laptop is told it is the satellite and paired with
 * the PC, and where either machine reads what the other is doing.
 *
 * Self-contained, like RemotePanel: LOOK → SYSTEM hosts it on the board, and the satellite's own
 * LINK window (`#link`) hosts it alone. It renders nothing on a page served over the bridge: none
 * of the `link:*` channels is in REMOTE_METHODS, so a paired device cannot change any of this.
 *
 * ARMED HANDS. On the board, what grants authority here asks first (ui/armedConfirm.ts). In the LINK
 * window (`standalone`) the gate is skipped, for the console's reason: no hand can press that
 * window (main names every window but the board and JARVIS a surface no button goes down on), and
 * it may not read whether hands are armed, which the gate would take as armed.
 */

function statusLine(status: LinkStatusView): string {
  if (!status.peer) return '';
  const view: LinkView = {
    role: status.role,
    self: { name: status.self.name, cpu: null, busy: 0 },
    peer: { name: status.peer.hello?.name ?? '', cpu: status.peer.beat?.cpu ?? null, busy: status.peer.beat?.busy ?? 0, state: status.peer.state, runner: status.peer.beat?.runner ?? 'unknown' },
    flow: 'idle'
  };
  return peerLine(view);
}

export function LinkPanel({ standalone = false }: { standalone?: boolean }): React.JSX.Element | null {
  const onRemotePage = document.documentElement.dataset['remote'] === '1';
  const available = !onRemotePage && typeof window.skynet['link:status'] === 'function';
  const [status, setStatus] = useState<LinkStatusView | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ level: 'ok' | 'warn' | 'fault'; text: string } | null>(null);

  const say = useCallback((level: 'ok' | 'warn' | 'fault', text: string): void => setSaid({ level, text }), []);

  const refresh = useCallback(async (): Promise<void> => {
    if (!available) return;
    try { setStatus(await window.skynet['link:status']()); } catch { /* shown as unavailable */ }
  }, [available]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => (available ? window.skynet.on('link:state', (next) => setStatus(next)) : undefined), [available]);
  useVisibleInterval(() => void refresh(), 5000);

  if (onRemotePage) return null;
  if (!available) return <div className="look-note">Restart SkynetOS to use the link: the running copy predates it.</div>;
  if (!status) return <div className="look-note">Reading…</div>;

  /** One guarded action: every call can reject as well as answer `ok: false`, and each says what happened. */
  const act = async (what: string, run: () => Promise<{ ok: boolean; error?: string; message?: string }>, done?: string): Promise<void> => {
    setBusy(true);
    try {
      const result = await run();
      if (result.ok) say(result.error ? 'warn' : 'ok', result.error ?? result.message ?? done ?? 'done');
      else say('fault', result.error ?? result.message ?? `${what} FAILED`);
    } catch (err) {
      say('fault', `${what} FAILED — ${(err as Error).message ?? String(err)}`);
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  const settings = status.settings;
  const satellite = settings.role === 'satellite';
  const address = url ?? settings.primaryUrl;

  const setRole = async (on: boolean): Promise<void> => {
    if (on && !standalone && !(await confirmIfArmed('Make this machine the satellite?', 'It will dial the PC at the address below and take the work the PC hands it.', say))) return;
    await act('COULD NOT CHANGE THE ROLE', () => window.skynet['link:set']({ role: on ? 'satellite' : 'solo', primaryUrl: address }),
      on ? 'this machine is the satellite — pair it with the PC below' : 'this machine is on its own again');
  };

  const saveAddress = async (): Promise<void> => {
    if (!standalone && !(await confirmIfArmed('Point this machine at that address?', address, say))) return;
    await act('COULD NOT SAVE THE ADDRESS', () => window.skynet['link:set']({ primaryUrl: address }), 'address saved');
    setUrl(null);
  };

  const pair = async (): Promise<void> => {
    if (!standalone && !(await confirmIfArmed('Pair this machine with the PC?', 'It becomes one of the PC\'s paired devices, as its satellite.', say))) return;
    await act('PAIRING', () => window.skynet['link:pair'](code), 'paired — linking');
    setCode('');
  };

  const unpair = async (): Promise<void> => {
    if (!standalone && !(await confirmIfArmed('Unpair this machine from the PC?', 'It must be paired again with a new code before it can reach the PC.', say))) return;
    await act('UNPAIR', () => window.skynet['link:unpair'](), 'unpaired on this side — REVOKE it in the PC\'s REMOTE panel too');
  };

  const runner = async (on: boolean): Promise<void> => {
    if (on && !standalone && !(await confirmIfArmed('Keep the WSL runner awake?', 'While SkynetOS is open, this machine\'s self-hosted runner stays online and takes CI jobs.', say))) return;
    await act('COULD NOT CHANGE THE RUNNER SETTING', () => window.skynet['link:set']({ wslRunner: on }), on ? 'the runner is kept awake while SkynetOS is open' : 'the runner is left to sleep');
  };

  const tests = async (): Promise<void> => {
    if (!standalone && !(await confirmIfArmed('Run the tests on both machines?', 'The suite is cut by free processors; each machine runs its share in its own checkout.', say))) return;
    say('ok', 'running the tests — this takes a minute or two');
    await act('THE TEST RUN', () => window.skynet['link:runTests']());
  };

  const line = statusLine(status);
  const roleLine = status.role === 'primary' ? 'THIS MACHINE IS THE PRIMARY · THE GLOBE'
    : status.role === 'satellite' ? 'THIS MACHINE IS THE SATELLITE · THE MOON'
      : 'THIS MACHINE IS ON ITS OWN';

  return (
    <div className={`remote-panel link-panel${standalone ? ' standalone' : ''}`}>
      <div className="link-role">{roleLine}</div>
      <div className="look-note">
        {status.self.name} · {status.self.cores} processors · {status.self.commit ? `at ${status.self.commit.slice(0, 7)}${status.self.dirty ? ', with uncommitted changes' : ''}` : 'no checkout'}
      </div>

      {status.role !== 'primary' ? (
        <>
          <label className="look-check">
            <input type="checkbox" disabled={busy} checked={satellite} onChange={(e) => void setRole(e.target.checked)}
              title={satellite ? 'Make this machine stand alone again' : 'Make this machine the satellite of the PC at the address below'} />
            This machine is the satellite (the laptop)
          </label>
          <div className="link-field">
            <input type="text" className="link-input" spellCheck={false} value={address} placeholder="https://<pc>.<tailnet>.ts.net"
              onChange={(e) => setUrl(e.target.value)} aria-label="The PC's tailnet address" title="The PC's address as its REMOTE panel shows it after PUBLISH TO MY TAILNET" />
            <button type="button" className="btn" disabled={busy || address === settings.primaryUrl} onClick={() => void saveAddress()} title="Save the PC's address">SAVE</button>
          </div>
        </>
      ) : (
        <div className="look-note">A laptop has paired with this PC as its satellite. To stop being the primary, REVOKE it in the device list above.</div>
      )}

      {line ? <div className={`link-peer state-${status.peer?.state ?? 'offline'}`}>{line}</div> : null}
      {status.note ? <div className="look-note warn">{status.note}</div> : null}
      {status.peer?.hello ? (
        <div className="look-note">
          {status.peer.hello.cores} processors · {status.peer.hello.commit ? `at ${status.peer.hello.commit.slice(0, 7)}${status.peer.hello.dirty ? ', with uncommitted changes' : ''}` : 'no checkout'}
          {status.peer.hello.commit && status.self.commit && status.peer.hello.commit !== status.self.commit ? ' · NOT THE SAME COMMIT: a test run stays on one machine' : ''}
          {status.peer.beat ? ` · runner ${status.peer.beat.runner}${status.peer.beat.onBattery ? ' · on battery' : ''}` : ''}
        </div>
      ) : null}

      {satellite && !status.paired ? (
        <>
          <div className="look-note">At the PC: press L, open SYSTEM, REMOTE, then PAIR A DEVICE. Type the code it shows here.</div>
          <div className="link-field">
            <input type="text" className="link-input code" spellCheck={false} value={code} placeholder="ABCD-EFGH" maxLength={12}
              onChange={(e) => setCode(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === 'Enter' && code.trim()) void pair(); }}
              aria-label="The one-time code from the PC" title="The 8 characters the PC's REMOTE panel shows" />
            <button type="button" className="btn" disabled={busy || code.trim().length < 8} onClick={() => void pair()} title="Trade the code for this machine's own token">PAIR WITH THE PC</button>
          </div>
        </>
      ) : null}

      {satellite && status.paired ? (
        <div className="link-buttons">
          <button type="button" className="btn" disabled={busy} onClick={() => void act('COULD NOT OPEN IT', () => window.skynet['link:show']('pc'), 'the PC\'s console')} title="The PC's console, in its window on this laptop. Everything in it runs on the PC">THE PC&apos;S CONSOLE</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void act('COULD NOT OPEN IT', () => window.skynet['link:show']('local'), 'this laptop\'s console')} title="This laptop's own console: the agents that run here">THIS LAPTOP&apos;S CONSOLE</button>
          <button type="button" className="btn tiny" disabled={busy} onClick={() => void unpair()} title="Forget the pairing on this side">UNPAIR</button>
        </div>
      ) : null}

      {status.role !== 'satellite' && status.self.commit ? (
        <button type="button" className="btn" disabled={busy} onClick={() => void tests()}
          title="npm test, cut between the two machines by free processors. With no laptop linked, or the two not at one clean commit, it all runs here">
          {status.peer?.state === 'linked' ? 'RUN THE TESTS ON BOTH MACHINES' : 'RUN THE TESTS'}
        </button>
      ) : null}

      <label className="look-check">
        <input type="checkbox" disabled={busy} checked={settings.wslRunner} onChange={(e) => void runner(e.target.checked)}
          title="Hold WSL open so this machine's self-hosted GitHub runner stays online. It registers and changes nothing" />
        Keep this machine&apos;s WSL runner awake while SkynetOS is open
      </label>
      <div className="look-note">{status.runner.detail || `runner: ${status.runner.state}`}</div>

      {said ? <div className={`look-note ${said.level === 'ok' ? 'ok' : 'warn'}`} role="status">{said.text}</div> : null}

      {status.jobs.length ? (
        <div className="remote-devices">
          {status.jobs.slice(0, 6).map((j) => (
            <div key={j.id} className="remote-device" title={j.message}>
              <span className="remote-device-name">{j.what}</span>
              <span className="remote-device-seen">{j.on === 'satellite' ? 'laptop' : 'PC'} · {j.state}{j.message ? ` · ${j.message.slice(0, 90)}` : ''}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The satellite's own LINK window (`#link`): the panel, alone. */
export function LinkApp(): React.JSX.Element {
  return (
    <div className="link-app">
      <div className="link-title">SKYNETOS · LINK</div>
      <LinkPanel standalone />
    </div>
  );
}
