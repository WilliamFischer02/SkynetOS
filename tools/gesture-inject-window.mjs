/*
 * tools/gesture-inject-window.mjs — the window `tools/gesture-inject-probe.ts clicks` and `uipi` click in.
 *
 * Those probes press the real mouse buttons, so they only ever do so inside a window they own
 * and have verified is under the cursor. This is that window: a small always-on-top Electron
 * page that counts what ARRIVES (button downs and ups, moves and the buttons Windows says are
 * held as each arrives, context menus), so "one hundred downs and one hundred ups, in order" is
 * read from the receiving end and not from what was sent.
 *
 * It injects nothing and decides nothing. The probe (a Node process) asks it over the Node IPC
 * channel it was spawned with: 'state' is answered with the page's counters and the page's
 * content rectangle in physical pixels; 'quit' closes it. `contextmenu` is cancelled and counted,
 * so no menu ever opens. `--hidden` creates the window without showing it (a plumbing check).
 */

import { app, BrowserWindow, screen } from 'electron';

const HIDDEN = process.argv.includes('--hidden');

const PAGE = `<!doctype html><meta charset="utf-8"><title>SkynetOS gesture injector probe</title>
<body style="margin:0;background:#0a1420;color:#7fb4e6;font:14px monospace;display:grid;place-items:center;height:100vh;user-select:none">
<div>gesture injector probe: hands off the mouse</div>
<script>
  const p = window.__p = { log: [], moves: 0, buttons: 0, moveAt: 0, contextmenu: 0 };
  const btn = (b) => (b === 0 ? 'L' : b === 2 ? 'R' : 'other');
  addEventListener('mousedown', (e) => p.log.push({ k: 'down', b: btn(e.button), t: Date.now() }), true);
  addEventListener('mouseup', (e) => p.log.push({ k: 'up', b: btn(e.button), t: Date.now() }), true);
  // MouseEvent.buttons is what Windows says is held as the move arrives: bit 0 left, bit 1 right.
  addEventListener('mousemove', (e) => { p.moves++; p.buttons = e.buttons; p.moveAt = Date.now(); }, true);
  addEventListener('contextmenu', (e) => { e.preventDefault(); p.contextmenu++; }, true);
</script>`;

async function main() {
  await app.whenReady();
  const area = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x: Math.round(area.x + area.width / 2 - 260),
    y: Math.round(area.y + area.height / 2 - 180),
    width: 520,
    height: 360,
    show: !HIDDEN,
    alwaysOnTop: !HIDDEN,
    resizable: false,
    minimizable: false,
    title: 'SkynetOS gesture injector probe',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  if (!HIDDEN) win.setAlwaysOnTop(true, 'screen-saver');
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  if (!HIDDEN) {
    win.show();
    win.focus();
  }

  process.on('message', async (message) => {
    if (message === 'quit') return app.exit(0);
    if (message !== 'state') return;
    try {
      const page = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__p)'));
      process.send?.({ ...page, rect: screen.dipToScreenRect(win, win.getContentBounds()), visible: win.isVisible() && !win.isMinimized() });
    } catch (err) {
      process.send?.({ log: [], moves: 0, buttons: 0, moveAt: 0, contextmenu: 0, rect: { x: 0, y: 0, width: 0, height: 0 }, visible: false, error: String(err) });
    }
  });
  // The probe is the only reason this window exists.
  process.on('disconnect', () => app.exit(0));
}

app.on('window-all-closed', () => app.exit(0));
void main();
