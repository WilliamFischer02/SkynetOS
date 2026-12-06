import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { SkynetBridge } from '@shared/ipc.js';
import { App } from './App.js';
import { AvatarApp } from './ui/AvatarApp.js';
import { HologramApp } from './ui/HologramApp.js';
import { ConfirmApp } from './ui/ConfirmApp.js';
import { ConsoleApp } from './ui/ConsoleApp.js';
import { LinkApp } from './ui/LinkPanel.js';
import { installRemoteBridge, isRemotePage } from './remote/shim.js';
import { RemoteGate } from './remote/RemoteGate.js';
import './styles.css';
// The layout manager, icons and app panels: after styles.css so its overrides win, before the compact layer.
import './ui/chrome.css';
import './ui/mobile.css';

declare global {
  interface Window {
    /** The only surface the renderer has on the OS. See src/preload/index.ts. */
    skynet: SkynetBridge;
  }
}

const host = document.getElementById('root');
if (!host) throw new Error('#root missing from index.html');

/*
 * Boot marks from the renderer's side (2026-09-26 audit), printed only with `?perf=1` in the URL
 * (main sets it from SKYNET_PERF). `performance.now()` here counts from navigation start, so the
 * first line says how long the document and the bundle took before any script of ours ran, and
 * the smoke log shows it beside main's `[boot]` lines.
 */
const perfBoot = /[?&]perf=1/.test(window.location.search);
if (perfBoot) {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  console.info(
    `[ui] perf script-start ${performance.now().toFixed(0)} ms after navigation` +
    (nav ? ` (request ${nav.requestStart.toFixed(0)} · response-end ${nav.responseEnd.toFixed(0)} · dom-interactive ${nav.domInteractive.toFixed(0)})` : '')
  );
  requestAnimationFrame(() => console.info(`[ui] perf first-frame ${performance.now().toFixed(0)} ms after navigation`));
}

/*
 * One bundle, two pages: the board, and at `#avatar` the JARVIS face window
 * (src/main/services/avatar-window.ts). The face window passes its chrome scale in the hash,
 * because it cancels the OS display scale exactly as the board window does.
 */
const isAvatar = window.location.hash.startsWith('#avatar');
// A fourth page, at `#hologram`: the JARVIS Voice window (src/main/services/hologram-window.ts).
const isHologram = window.location.hash.startsWith('#hologram');
// A fifth, at `#confirm`: the themed yes/no (src/main/services/confirm-window.ts). One channel.
const isConfirm = window.location.hash.startsWith('#confirm');
// A seventh, at `#link`: this machine's own LINK panel (src/main/services/satellite-window.ts, docs/15).
const isLink = window.location.hash.startsWith('#link');
if (isAvatar || isHologram || isConfirm || isLink) {
  document.body.classList.add(isAvatar ? 'avatar-mode' : isHologram ? 'hologram-mode' : isLink ? 'link-mode' : 'confirm-mode');
  const ui = Number(new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('ui')) || 1;
  document.documentElement.style.setProperty('--ui-scale', String(Math.min(3, Math.max(1, Math.round(ui)))));
}

/*
 * A third page: the same board, served to a phone, tablet or other computer by the remote server
 * (docs/08). It has no preload, so `window.skynet` is installed here, over the remote bridge, before
 * anything reads it; RemoteGate pairs and connects before the app mounts.
 */
const remoteClient = !isAvatar && !isHologram && !isConfirm && !isLink && isRemotePage() ? installRemoteBridge() : null;

/*
 * A sixth, at `#console`: the console (src/main/services/console-window.ts, docs/12), the window
 * that opens at launch. A paired device gets the console too, since 2026-11-28: it is what William
 * reaches for from a phone. `#board` on a device still gives the board.
 */
const wantsBoard = window.location.hash.startsWith('#board');
const isConsole = !isLink && (window.location.hash.startsWith('#console') || (remoteClient !== null && !wantsBoard));
if (isConsole) {
  document.body.classList.add('console-mode');
  const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  const ui = Number(params.get('ui')) || 1;
  const sf = Number(params.get('sf')) || 1;
  document.documentElement.style.setProperty('--ui-scale', String(Math.min(3, Math.max(1, Math.round(ui)))));
  // The terminal's text follows the display's real scale, not the chrome's whole-number one.
  document.documentElement.style.setProperty('--term-scale', String(Math.min(4, Math.max(1, sf))));
}

// The compact layout (ui/mobile.css): small windows, and any touch-first screen.
const compactQuery = window.matchMedia('(max-width: 820px), (pointer: coarse)');
const applyCompact = (): void => { document.documentElement.classList.toggle('compact', compactQuery.matches); };
applyCompact();
compactQuery.addEventListener('change', applyCompact);

createRoot(host).render(
  <StrictMode>
    {isAvatar ? <AvatarApp /> : isHologram ? <HologramApp /> : isConfirm ? <ConfirmApp /> : isLink ? <LinkApp />
      : remoteClient ? <RemoteGate client={remoteClient}>{isConsole ? <ConsoleApp /> : <App />}</RemoteGate>
      : isConsole ? <ConsoleApp /> : <App />}
  </StrictMode>
);
