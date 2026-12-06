import { join } from 'node:path';
import { BrowserWindow, screen, session, shell, type Session } from 'electron';
import { LINK_AWAY_PREFIX, linkAddress, linkPageMayLoad } from '@shared/link.js';
import { linkRole, linkStatus, linkToken, onLinkChange } from './link.js';
import { getSettings } from './settings.js';

/**
 * The satellite's two windows (docs/15-LINK.md).
 *
 * THE PC WINDOW is the PC's own console, on the laptop: the page the PC's remote server serves to
 * any paired device (docs/08), in a window of this app instead of a browser tab. It is the PC's
 * page, so it always matches the PC's version of SkynetOS, and everything typed into it runs on the
 * PC. It is held as tightly as a page can be:
 *   - its own session (`persist:skynet-link`), which can reach the PC's address and NOTHING else:
 *     every other request is cancelled, so the page cannot load or call anything off the tailnet;
 *   - no preload, no bridge, no Node: it has no way to this laptop at all;
 *   - sandboxed, and it cannot navigate away from the PC's address or open a window.
 * The default session, which the board, the console and JARVIS use, still refuses every http(s)
 * request, as it always has (index.ts).
 *
 * This laptop is ONE paired device. Main holds its token (services/link.ts, sealed); the page keeps
 * a device token in its own storage, as it does in a phone's browser. So the page is given this
 * device's token once, into that storage, and connects as the same device main's link does.
 *
 * THE LINK WINDOW is this machine's own LINK panel (`#link`), with the bridge, for pairing and for
 * seeing the link's state. It is what a satellite opens on until it is paired.
 */

const PARTITION = 'persist:skynet-link';
const TOKEN_KEY = 'skynet.remote.token';

let pcWin: BrowserWindow | null = null;
let linkWin: BrowserWindow | null = null;
let guarded: Session | null = null;
let showLocal: (() => void) | null = null;
/** The token the page was last given. The same one is never given twice: a page that dropped it was refused. */
let given: string | null = null;
let retry: ReturnType<typeof setInterval> | null = null;

/** Main hands in how to bring this laptop's own console forward. */
export function setLocalConsoleOpener(open: () => void): void {
  showLocal = open;
}

export function satelliteWindow(): BrowserWindow | undefined {
  return pcWin && !pcWin.isDestroyed() ? pcWin : undefined;
}

export function linkWindow(): BrowserWindow | undefined {
  return linkWin && !linkWin.isDestroyed() ? linkWin : undefined;
}

/** May this sender call the `link:*` channels? The link window, beside the board and the console (src/main/ipc.ts). */
export function isLinkSender(sender: Electron.WebContents): boolean {
  return linkWindow()?.webContents === sender;
}

function address(): ReturnType<typeof linkAddress> {
  return linkAddress(getSettings().link.primaryUrl);
}

function guardedSession(): Session {
  if (guarded) return guarded;
  const ses = session.fromPartition(PARTITION);
  // The address is read at each request: change it in settings and the old one is refused at once.
  // Every request that leaves the machine, sockets included (the default session's own rule is the same shape, index.ts).
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (details, cb) => {
    const ok = linkPageMayLoad(details.url, getSettings().link.primaryUrl);
    if (!ok) console.warn(`[link] the PC window was refused ${details.url.slice(0, 120)}`);
    cb({ cancel: !ok });
  });
  // The console page pastes and copies. It is given nothing else: no camera, microphone, location, notifications.
  const allowed = new Set(['clipboard-read', 'clipboard-sanitized-write']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  guarded = ses;
  return ses;
}

/**
 * The pairing is gone (unpaired here, refused by the PC, or the address changed): the PC window
 * closes and everything its page kept is wiped, the device token in its storage first of all. A
 * token main no longer holds is not left behind in a page's storage.
 */
export function forgetPcPage(): void {
  given = null;
  const win = satelliteWindow();
  if (win) win.close();
  void session.fromPartition(PARTITION).clearStorageData().catch((err: unknown) => {
    console.warn(`[link] could not clear the PC window's stored data: ${(err as Error).message}`);
  });
}

function awayPage(where: string, why: string): string {
  const safe = (s: string): string => s.replace(/[^\w .:/'-]/g, '');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>SkynetOS</title><style>
html,body{height:100%;margin:0;background:#04090F;color:#8FB8D8;font:13px/1.6 Consolas,'Cascadia Mono',monospace}
body{display:flex;align-items:center;justify-content:center;text-align:center}
b{display:block;color:#D8ECFF;font-size:15px;letter-spacing:.12em;margin-bottom:10px}i{font-style:normal;color:#5A7A96}
</style></head><body><div><b>THE PC CANNOT BE REACHED</b>${safe(where)}<br><i>${safe(why)}</i><br><br><i>This laptop keeps trying. Its own console is in the tray.</i></div></body></html>`;
  return `${LINK_AWAY_PREFIX}${encodeURIComponent(html)}`;
}

function loadPc(win: BrowserWindow): void {
  const a = address();
  if (!a) { void win.loadURL(awayPage('NO ADDRESS FOR THE PC IN SETTINGS', 'Open LINK and set it')); return; }
  void win.loadURL(`${a.origin}/`).catch(() => undefined);
}

/** The PC's console, in a window here. Only for a satellite that holds a token. */
export function createSatelliteWindow(): BrowserWindow {
  const existing = satelliteWindow();
  if (existing) return existing;
  const area = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1500, Math.max(960, Math.round(area.width * 0.8))),
    height: Math.min(980, Math.max(640, Math.round(area.height * 0.86))),
    minWidth: 720,
    minHeight: 480,
    show: false,
    backgroundColor: '#04090F',
    title: 'SkynetOS · PC',
    autoHideMenuBar: true,
    webPreferences: {
      session: guardedSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
      // No preload: this page gets no bridge to this laptop (the page installs its own, to the PC, over its socket).
    }
  });
  win.once('ready-to-show', () => win.show());

  win.webContents.on('will-navigate', (event, url) => {
    if (linkPageMayLoad(url, getSettings().link.primaryUrl)) return;
    event.preventDefault();
    console.warn(`[link] blocked the PC window navigating to ${url.slice(0, 120)}`);
  });
  // A link an agent printed opens in this laptop's browser, as it does from the console at the PC.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The page titles itself "SkynetOS"; this window says which machine's it is.
  win.on('page-title-updated', (event) => { event.preventDefault(); });

  let away = false;
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || url.startsWith('data:')) return;
    away = true;
    void win.loadURL(awayPage(address()?.host ?? '', `${desc || 'no answer'} (${code})`));
  });
  win.webContents.on('dom-ready', () => {
    const a = address();
    const at = win.webContents.getURL();
    if (!a || !at.startsWith(`${a.origin}/`)) return;
    away = false;
    const token = linkToken();
    if (!token || token === given) return;
    given = token;
    // Into the PC origin's own storage, where the page keeps a device's token (src/renderer/remote/shim.ts), and nowhere else.
    const script = `(function(t){try{if(localStorage.getItem(${JSON.stringify(TOKEN_KEY)})!==t){localStorage.setItem(${JSON.stringify(TOKEN_KEY)},t);return true}}catch(e){}return false})(${JSON.stringify(token)})`;
    void win.webContents.executeJavaScript(script).then((changed) => {
      if (changed === true && !win.isDestroyed()) win.webContents.reload();
    }).catch(() => undefined);
  });

  // While the PC is away the page is the note above: look again when the link says something, and every 15 s.
  const again = (): void => {
    if (win.isDestroyed()) return;
    // The PC refused this device, or William unpaired it: the page goes with the token.
    if (!linkToken()) { forgetPcPage(); return; }
    if (away) loadPc(win);
  };
  const off = onLinkChange(again);
  retry ??= setInterval(again, 15_000);

  pcWin = win;
  win.on('closed', () => {
    off();
    if (retry) { clearInterval(retry); retry = null; }
    if (pcWin === win) pcWin = null;
  });
  loadPc(win);
  return win;
}

/** This machine's own LINK panel, in a small window: where a satellite is paired. */
export function createLinkWindow(): BrowserWindow {
  const existing = linkWindow();
  if (existing) { existing.show(); existing.focus(); return existing; }
  const win = new BrowserWindow({
    width: 560,
    height: 720,
    minWidth: 420,
    minHeight: 480,
    show: false,
    backgroundColor: '#04090F',
    title: 'SkynetOS · LINK',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(__dirname, '../preload/index.cjs')
    }
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', (event, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL'];
    if (dev && url.startsWith(dev)) return;
    event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const dev = process.env['ELECTRON_RENDERER_URL'];
  const scale = screen.getPrimaryDisplay().scaleFactor || 1;
  const hash = `link?ui=${Math.max(1, Math.round(scale + 0.25))}`;
  if (dev) void win.loadURL(`${dev}#${hash}`);
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { hash });
  linkWin = win;
  // The panel is told when the link changes, as the board's is (services/link.ts sends to the board and the console).
  const off = onLinkChange(() => {
    void linkStatus().then((status) => {
      if (!win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send('link:state', status);
    }).catch(() => undefined);
  });
  win.on('closed', () => { off(); if (linkWin === win) linkWin = null; });
  return win;
}

/** `link:show`: the PC's console in its window here, or this laptop's own console. */
export function showLinkWindow(which: 'pc' | 'local'): { ok: boolean; error?: string } {
  if (which === 'local') {
    if (!showLocal) return { ok: false, error: 'SKYNETOS IS STILL STARTING' };
    showLocal();
    return { ok: true };
  }
  if (linkRole() !== 'satellite') return { ok: false, error: 'THIS MACHINE IS NOT A SATELLITE — the PC\'s console is the console here' };
  if (!linkToken()) return { ok: false, error: 'PAIR WITH THE PC FIRST' };
  const win = createSatelliteWindow();
  if (!win.isVisible()) win.show();
  if (win.isMinimized()) win.restore();
  win.focus();
  return { ok: true };
}
