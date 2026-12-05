import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConverseTurn } from '@shared/converse.js';
import type { SkynetBridge } from '@shared/ipc.js';
import { JARVIS_TAIL_DEFAULT, cleanTurn, jarvisPaneItems, withTurn } from '@shared/jarvis-sight.js';
import '../console.css';
import './panes.css';
import './jarvis-pane.css';
import { clock, isRemote } from './util.js';

/**
 * JARVIS Voice in the console, read-only (2026-12-05).
 *
 * The sentences no spoken command understood, and what JARVIS answered, as a chat: William's lines
 * and JARVIS's, newest at the bottom, live. Read from the end of `conversation.jsonl` through
 * `console:jarvis` (the console window only), then each new turn as the `console:jarvis` event,
 * pushed by src/main/services/converse.ts as it is logged.
 *
 * Nothing here speaks to JARVIS: he does that through the JARVIS window, by voice or typed there.
 * A paired device is not shown it (docs/07 § JARVIS Voice: nothing of JARVIS Voice is a phone's).
 */

type Api = SkynetBridge;

export function JarvisPane({ api, compact }: { api: Api; compact: boolean }): React.JSX.Element {
  const remote = isRemote();
  const [turns, setTurns] = useState<ConverseTurn[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);

  useEffect(() => {
    if (remote) return;
    let live = true;
    const read = (): void => {
      api['console:jarvis'](JARVIS_TAIL_DEFAULT)
        .then((list) => {
          if (!live) return;
          // A turn that arrived while this read was on its way is kept, after what was read.
          setTurns((had) => (had ?? []).reduce((acc, turn) => withTurn(acc, turn), list.map(cleanTurn).filter((t): t is ConverseTurn => t !== null)));
          setError(null);
        })
        .catch((err: Error) => { if (live) setError(err.message); });
    };
    read();
    const off = api.on('console:jarvis', (turn) => {
      const clean = cleanTurn(turn);
      if (clean) setTurns((list) => withTurn(list ?? [], clean));
    });
    window.addEventListener('skynet:reconnected', read);
    return () => { live = false; off(); window.removeEventListener('skynet:reconnected', read); };
  }, [api, remote]);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const items = useMemo(() => jarvisPaneItems(turns ?? []), [turns]);

  return (
    <div className={`jv-pane${compact ? ' compact' : ''}`}>
      <div className="cx-head jv-head">
        <span className="jv-mark" aria-hidden="true" />
        <div className="cx-head-text">
          <div className="cx-head-name">JARVIS VOICE<span className="jv-tag">READ-ONLY</span></div>
          <div className="cx-head-sub">
            {compact
              ? "JARVIS Voice's conversation. Read-only: speak to it through the JARVIS window."
              : "JARVIS Voice's conversation, read-only. You speak to it through the JARVIS window; what a command carried out is not here, only what it answered."}
          </div>
        </div>
      </div>
      <div
        className="cx-chat jv-chat"
        ref={box}
        role="log"
        aria-live="polite"
        aria-label="JARVIS Voice's conversation"
        tabIndex={0}
        onScroll={(event) => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
      >
        {remote && <div className="cx-box dim">SHOWN AT THE PC ONLY.<br />JARVIS VOICE&apos;S CONVERSATION IS NOT SENT TO A PAIRED DEVICE.</div>}
        {!remote && error && <div className="cx-box fault" role="alert">COULD NOT READ JARVIS VOICE&apos;S CONVERSATION<br />{error}</div>}
        {!remote && !error && turns === null && <div className="cx-box dim">READING…</div>}
        {!remote && !error && turns !== null && !turns.length && (
          <div className="cx-box dim">NOTHING SAID YET.<br />SAY &quot;JARVIS&quot;, THEN A QUESTION NO COMMAND COVERS, AND THE EXCHANGE APPEARS HERE.</div>
        )}
        {items.map((item) => {
          if (item.kind === 'day') return <div key={item.key} className="cx-msg note jv-day">{item.label}</div>;
          const william = item.who === 'william';
          return (
            <div key={item.key} className={`cx-msg ${william ? 'user' : 'assistant'} jv-turn`}>
              <div className="cx-msg-head">{william ? (item.typed ? 'YOU · TYPED' : 'YOU') : 'JARVIS'}<span>{clock(item.at)}</span></div>
              <div className="jv-text">{item.text}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
