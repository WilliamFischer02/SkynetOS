import { join } from 'node:path';
import { mkdirSync, promises as fsp, realpathSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { app, BrowserWindow, screen, session, shell } from 'electron';
import { DEFAULT_FOOTPRINT, type Board, type NodeKind } from '@shared/types.js';
import { findFreeSpaceOnBoard } from './services/placement.js';
import { callAsAgent, registerIpc } from './ipc.js';
import { controlFile, startControlServer, stopControlServer } from './services/control-server.js';
import { programRoot } from './services/home.js';
import { writeMcpConfig } from './services/mcp-config.js';
import { bootMark, bootStart, setBootWriter } from './services/boot-timing.js';
import { dispatchMail } from './services/mail-dispatch.js';
import { applyStandingOrders } from './services/face-brief.js';
import { getSettings, trustedRoots } from './services/settings.js';
import { boardRoot, findNode, listBoards, loadBoard, pruneSnapshotsAsync } from './services/board-store.js';
import { closeDb, liveSessions, reapDeadSessions } from './services/db.js';
import { listSessions, noteOpenAtClose, onSessionsChanged, reopenAfterRestart, restoreSessions, sweepSessions } from './services/session-manager.js';

/** The agents open in the console at the last close, by name (session-manager.ts `noteOpenAtClose`). */
const openAtCloseFile = (): string => join(app.getPath('userData'), 'open-at-close.json');
import { onServicesChanged, serviceFor, startService, stopAllServices, sweepServices } from './services/service-runner.js';
import { onFileChanged, stopWatching } from './services/watchers.js';
import { closeAllChatWindows } from './services/chat-window.js';
import { setQuestionDesk } from './services/confirm-window.js';
import { consoleRoster, consoleWindow, createConsoleWindow, showConsole, toConsole, wireConsoleEvents } from './services/console-window.js';
import { onGroupPost, onRequests, probeElevation, wireConsoleExtras } from './services/console-extras.js';
import { agentStatus, purgeLaunchSettings, sendToAgent, stopAgentPtys } from './services/agent-pty.js';
import { consoleSmokeRequested, runConsoleSmoke } from './services/console-smoke.js';
import { boardWindow, setBoardWindow } from './services/main-window.js';
import { runTaskForPeer, startScheduler, stopScheduler } from './services/scheduler.js';
import { linkRole, linkToken, prepareLink, startLink, stopLink } from './services/link.js';
import { createLinkWindow, createSatelliteWindow, setLocalConsoleOpener } from './services/satellite-window.js';
import { startVaultAccess, stopVaultAccess } from './services/vault-graph.js';
import { startScheduleFeed, stopScheduleFeed } from './services/schedule-feed.js';
import { onUpdateStatus, startUpdater, stopUpdater, updateStatus } from './services/updater.js';
import { claimSingleInstance, onVoiceOnlyLaunch } from './services/instance.js';
import { singleInstanceApplies } from '@shared/boot.js';
import { hasVoiceOnlyFlag, shouldQuitOnClose, stayReason, type AppWindow, type CloseState } from '@shared/voice-only.js';
import type { EventName } from '@shared/ipc.js';
import { onAwayLog, onAwayState, startPresence, stopPresence } from './services/presence.js';
import { ensureAvatarFolder, stopAvatarWatchers } from './services/avatar-frames.js';
import { closeAllFaces, initAvatarWindows } from './services/avatar-window.js';
import { attachHologramScene, closeHologramWindow, hologramWindow, initHologramWindow, onHologramClosed, onHologramMinimized, sendToHologram, showHologram } from './services/hologram-window.js';
import { say, setSpeechHandlers, startSpeechAtBoot, stopSpeaking, whenSpeechIdle } from './services/speech.js';
import { setTurnEffects, setTurnHandlers, speechQuietMs, turnState } from './services/turn.js';
import { setTurnTimingFile } from './services/turn-timing.js';
import { feedSessions, onScene, startActivityFeed, stopActivityFeed } from './services/activity-feed.js';
import { desktopAutomationRecent, haltPlan, setDesktopHandlers } from './services/desktop.js';
import { dictationRecent } from './services/dictate.js';
import { agentSurfaceBounds, gestureOsActive, gestureOsIndicatorHidden, gestureTurnStopApi, gestureVoiceApi, restoreGestureOs, setGestureOsHandlers, shutdownGestureOs, watchGestureOsDisplays } from './services/gesture-os.js';
// docs/14 § Presence: live hands for the Workbench. The feed, the frame tap it rides on, and who has the hands.
import { setGestureOsFrameTap, setGestureOsRoute } from './services/gesture-os.js';
import { sendHologramControl } from './services/hologram-control.js';
import { startGlobeRelations, stopGlobeRelations } from './services/globe-relations.js';
import { createQuitHold } from './services/quit-hold.js';
import { hologramWorkbenchHasHands, onHologramWorkbenchHands } from './services/hologram-window.js';
import { initWorkbenchHands } from './services/workbench-hands.js';
import { initWorkbenchWorld } from './services/workbench-world.js';
import { confirmAtlasOnce, onMap, refreshWorldFlags, setAtlasGate, worldRev, worldSnapshot } from './services/globe-atlas-store.js';
// Wave 3 (2026-11-30): the hook endpoint, the agents report, what changed, deeds, the wrist, whose map, the stations.
import { initClaudeHooks } from './services/claude-hooks.js';
import { initWorkbenchAgents, workbenchAgentsFollow } from './services/workbench-agents.js';
import { initWorkbenchSince } from './services/workbench-since.js';
import { createWorkbenchDeeds } from './services/workbench-deeds.js';
import { initDeedDoor, noteSentenceOut } from './services/workbench-door.js';
import { initWorkbenchTicks } from './services/workbench-ticks.js';
import { noteAgentHeard, noteAgentSessionEnded, startWorkbenchSources, stopWorkbenchSources, witnessedAgentActivity } from './services/workbench-sources.js';
import { initWorkbenchStations } from './services/workbench-stations.js';
import { isOwnWrite, ownWriteWithin, ownWritesKnownFrom, setOwnStores } from './services/own-writes.js';
import { admitPath, initPathAdmit } from './services/path-admit.js';
import { gestureOsHaptic } from './services/gesture-os.js';
import { gestureOsConfig } from '@shared/gesture-os-settings.js';
import type { SinceHint } from '@shared/workbench-since-build.js';
import { openWithEditor } from './services/editors.js';
import { pauseIfArmed, pinchCanPress } from '@shared/gesture-os-words.js';
import { remoteBroadcast, setRemoteDispatch, setRemoteHandsProbe, startRemoteIfEnabled, stopRemote } from './services/remote.js';
import { callAsRemote } from './ipc.js';
import { stopNodeMoods } from './services/avatar-mood.js';
import { stopWindowTracker } from './services/window-tracker.js';
import { loadWindowState, trackWindowState } from './services/window-state.js';
import { watchWindowChanges } from './services/window-controls.js';
import { denyAllPermissions } from './services/permissions.js';
import { installVisionProtocol, registerVisionScheme, restoreVision, setVisionHandlers, stopVision } from './services/vision.js';
import { restoreVoice, setVoiceHandlers, stopVoice, voiceStatus } from './services/voice.js';
import { attachMinimizeToTray, destroyTray, initTray, showBoard, trayUp } from './services/tray.js';
import { actWithoutBoard } from './services/voice-only.js';
import { clearBoardContext } from './services/board-context.js';

/*
 * One SkynetOS at a time, newest wins: a copy started while another runs asks it to close and
 * takes over. Claimed here, at load, because the lock must be taken before any window exists. A
 * smoke run is exempt, so it never closes the copy William is using. See services/instance.ts.
 */
/*
 * JARVIS Voice alone (docs/11 § The window → Voice only; William, 2026-11-11: "allow the JARVIS Voice
 * program to run independently of SkynetOS's main board being open"). `--voice-only` on the
 * executable, or `npm run voice` in dev, starts the hologram, the tray, voice, speech and the desktop
 * helper and NO board window. Never in a smoke capture, which drives the board. A second copy
 * started this way asks the running one to open JARVIS instead of replacing it (services/instance.ts).
 */
const voiceOnlyLaunch = hasVoiceOnlyFlag(process.argv) && !process.env['SKYNET_SMOKE_DIR'];
const instanceClaim: Promise<boolean> = singleInstanceApplies(process.env) ? claimSingleInstance({ voiceOnly: voiceOnlyLaunch }) : Promise.resolve(true);

const isDev = !app.isPackaged;

/*
 * Kill Chromium's LCD subpixel text rendering, before anything creates a window.
 *
 * docs/02 anti-mush rule 8 forbids sub-pixel antialiasing. The CSS lever for it,
 * `-webkit-font-smoothing: none`, is a no-op on Windows — Chromium renders text through
 * DirectWrite and ignores it. A colour census of a screenshot proved it: the HUD text contained
 * rgb(224,132,27) and rgb(148,196,214), which are red/green subpixel fringes on glyph edges, not
 * blends of any two palette colours.
 *
 * These two switches are the real controls. `disable-lcd-text` forces greyscale antialiasing so
 * there is no colour fringing at all, and `disable-font-subpixel-positioning` makes glyphs land
 * on whole pixels instead of fractional ones, which is what a pixel font needs to stay crisp.
 *
 * Glyph edges in the DOM chrome still carry intermediate greys — that is what antialiasing is,
 * and the browser's text stack is not ours to replace. The palette-purity guarantee is scoped
 * to the canvas, where the board lives and where it is verified pixel by pixel. Board silkscreen
 * goes through renderSilkText, which thresholds alpha to binary and forces one exact palette
 * colour, precisely so it does not depend on any of this.
 */
/*
 * The vision page's scheme. Electron accepts privileged scheme registration only before the app is
 * ready, so it happens here at module load rather than inside whenReady. See services/vision.ts:
 * MediaPipe cannot load on a file:// page at all, and the page has to be served from its own
 * origin for its wasm and model to be same-origin.
 */
registerVisionScheme();

app.commandLine.appendSwitch('disable-lcd-text');
app.commandLine.appendSwitch('disable-font-subpixel-positioning');
/*
 * A smoke run shares userData with William's live copy, so Chromium's disk caches are locked by
 * the other process ("Unable to move the cache: Access is denied", then a GPU cache that fails to
 * create). The capture gets its own cache folder, beside its screenshots. Real runs are untouched.
 */
if (process.env['SKYNET_SMOKE_DIR']) {
  // `sessionData` is where Chromium keeps Cache, Code Cache, GPUCache and storage; `userData`
  // (settings.json, skynet.db, the control file) stays shared with the live copy, as before.
  app.setPath('sessionData', join(process.env['SKYNET_SMOKE_DIR'], 'session'));
}

/**
 * Anti-mush rule 9: the window must not be fractionally scaled.
 *
 * Electron reports devicePixelRatio = osScaleFactor * zoomFactor in the renderer. At Windows'
 * 125% the OS factor is 1.25, so one CSS pixel covers 1.25 device pixels and every art pixel
 * lands on a fractional boundary — the exact shimmer this project treats as a crash-severity bug.
 *
 * docs/02 said to "snap to the nearest workable integer" zoom, but at 125% there is no workable
 * integer among the documented zooms: 1.25 * N is a whole number only for N in {4, 8, 12}, which
 * excludes zoom 2 and zoom 3 entirely. So instead of constraining the zoom, cancel the OS scale:
 * setZoomFactor(1 / scaleFactor) drives devicePixelRatio to exactly 1, and then 1 CSS px == 1
 * device px and every integer camera zoom is exact at any OS scaling. Logged either way.
 */
function neutralizeDisplayScaling(win: BrowserWindow): { scaleFactor: number; appliedZoomFactor: number } {
  const display = screen.getDisplayNearestPoint(win.getBounds());
  const scaleFactor = display.scaleFactor || 1;
  const appliedZoomFactor = 1 / scaleFactor;
  win.webContents.setZoomFactor(appliedZoomFactor);
  console.log(
    `[display] OS scaleFactor ${scaleFactor} -> zoomFactor ${appliedZoomFactor.toFixed(4)} ` +
    `(devicePixelRatio should now be 1; 1 art px = ${scaleFactor === 1 ? 1 : scaleFactor} device px at zoom 1)`
  );
  return { scaleFactor, appliedZoomFactor };
}

function createWindow(showWhenReady = true): BrowserWindow {
  /*
   * Where the window was last left, if that place is still on a screen (services/window-state.ts).
   * Not in a smoke run: a capture needs a known size, and must not overwrite William's.
   */
  const smokeRun = Boolean(process.env['SKYNET_SMOKE_DIR']);
  const DEFAULT_SIZE = { width: 1600, height: 1000 };
  const MIN_SIZE = { width: 960, height: 640 };
  const saved = smokeRun ? { ...DEFAULT_SIZE, maximized: false } : loadWindowState(DEFAULT_SIZE, MIN_SIZE);
  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    backgroundColor: '#0E1A14', // SKYNET mask-dark, so the first paint is already the board
    title: 'SkynetOS',
    autoHideMenuBar: true,
    webPreferences: {
      // docs/07-SECURITY.md. All four are hard requirements, not defaults to be relaxed later.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(__dirname, '../preload/index.cjs'),
      // Pixel art: never let Chromium apply its own smoothing to a canvas readback.
      backgroundThrottling: false
    }
  });

  win.once('ready-to-show', () => {
    neutralizeDisplayScaling(win);
    // Behind the console (docs/12) the board stays hidden until asked for.
    if (!showWhenReady) return;
    if (saved.maximized) win.maximize();
    win.show();
  });
  if (!smokeRun) trackWindowState(win);
  // The chrome's MAXIMIZE / RESTORE button follows the window however it changed (services/window-controls.ts).
  watchWindowChanges(win);

  // Re-apply when the window is dragged to a monitor with a different scale factor.
  win.on('moved', () => neutralizeDisplayScaling(win));

  /**
   * docs/07: deny every navigation and every new window. The only sanctioned way out of the app
   * is shell.openExternal for https:, which link.url nodes will use from the main process.
   */
  win.webContents.on('will-navigate', (event, url) => {
    const devServer = process.env['ELECTRON_RENDERER_URL'];
    if (isDev && devServer && url.startsWith(devServer)) return;
    event.preventDefault();
    console.warn(`[security] blocked in-window navigation to ${url}`);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    else console.warn(`[security] blocked window.open for non-https url ${url}`);
    return { action: 'deny' };
  });

  const devServer = process.env['ELECTRON_RENDERER_URL'];
  // SKYNET_PERF=1 turns on the renderer's `[ui] perf` counters (src/renderer/board/perf.ts).
  const perf = Boolean(process.env['SKYNET_PERF']);
  if (isDev && devServer) void win.loadURL(perf ? `${devServer}${devServer.includes('?') ? '&' : '?'}perf=1` : devServer);
  else void win.loadFile(join(__dirname, '../renderer/index.html'), perf ? { query: { perf: '1' } } : undefined);

  // Every dialog is parented to this window by reference, never by position in getAllWindows().
  setBoardWindow(win);
  return win;
}

/**
 * Headless smoke capture. `node tools/smoke-shot.mjs` sets SKYNET_SMOKE_DIR and this drives the
 * window: let it settle, screenshot it, hold D to pan, screenshot again, report devicePixelRatio,
 * quit. It is how M0's exit criterion ("a window opens showing a tiled substrate at 3x, WASD pans
 * it") gets demonstrated instead of claimed, and it is the seed of the M5 golden-image diff.
 */
async function runSmokeCapture(win: BrowserWindow, outDir: string): Promise<void> {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  mkdirSync(outDir, { recursive: true });

  /*
   * COORDINATE GOTCHA, learned the hard way: sendInputEvent takes DIP coordinates, but the
   * renderer's CSS pixels are DIP / zoomFactor. Main sets zoomFactor = 1/scaleFactor to force
   * devicePixelRatio to 1, so on this 200% display one DIP is TWO renderer CSS pixels. A grab at
   * DIP 192 lands at CSS 384, which at board zoom 3 is world pixel 128 — tile 8, not the tile 4
   * a naive reading predicts. That mismatch made an earlier version of this test grab a
   * different node than it named and report a failure that was not real. Never derive a grab
   * coordinate from an assumed camera position: snapshot the data, gesture, read back what
   * actually changed.
   */
  const shoot = async (name: string) => {
    const image = await win.webContents.capturePage();
    const file = join(outDir, name);
    writeFileSync(file, image.toPNG());
    const size = image.getSize();
    console.log(`[smoke] ${name}  ${size.width}x${size.height}`);
    return file;
  };

  try {
    await wait(2500); // font load + Pixi init + first frames
    // The getting-started card (ui/FirstRunHints.tsx) would sit over every capture on a fresh profile.
    // Hidden by a class rather than dismissed, so nothing is written; the layout audit shoots it once.
    await win.webContents.executeJavaScript(`document.documentElement.classList.add('smoke-capture')`).catch(() => undefined);
    const dpr = await win.webContents.executeJavaScript('window.devicePixelRatio');
    console.log(`[smoke] devicePixelRatio = ${String(dpr)} (must be 1 for pixel purity)`);

    await shoot('01-initial-3x.png');
    /*
     * The camera the first capture was taken at.
     *
     * Cropping a screenshot to inspect one component needs this, and computing it by hand means
     * reimplementing `contentBounds` outside the renderer and getting it wrong every time the
     * board changes shape. The renderer already publishes the live value; printing it turns every
     * later crop from arithmetic into a lookup.
     */
    console.log(`[smoke] 01-initial camera: ${await win.webContents.executeJavaScript(
      "(() => { const c = window.__skynetCamera; return c ? c.x + ',' + c.y + ' @' + c.zoom + 'x' : '(none)'; })()"
    ) as string}`);

    // Hold D. sendInputEvent goes through the same path as a real key, so this exercises the
    // actual listener rather than poking the camera directly.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'd' });
    await wait(1200);
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'd' });
    await wait(200);
    await shoot('02-after-pan-right.png');

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '4' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '4' });
    await wait(400);
    await shoot('03-zoom-4x.png');

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '2' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '2' });
    await wait(400);
    await shoot('04-zoom-2x.png');

    /*
     * SKYNET_SMOKE_SHOTS_ONLY: pictures and nothing that writes.
     *
     * Everything past this point edits the real board/ (a node drag, a notes edit, a hand-drawn
     * wire, each undone) and records a probe row in skynet.db. That is right for a full smoke run
     * and wrong for "let me see what the screen looks like" while William's own SkynetOS is open
     * on the same files. This mode takes the whole-board view and the key list, then quits: the
     * finally below still calls app.quit().
     */
    if (process.env['SKYNET_SMOKE_SHOTS_ONLY']) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '0' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '0' });
      await wait(600);
      await shoot('05-whole-board.png');

      /*
       * THE MATRIX, opened by its key and looked at twice: at rest, and part-way into the middle file.
       * Read-only: it loads every board and writes nothing. Escape twice leaves it as it was found.
       */
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'g' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'g' });
      await wait(1500);
      await shoot('07-matrix.png');
      for (let i = 0; i < 3; i++) {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '=' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '=' });
      }
      await wait(1200);
      await shoot('08-matrix-zoomed.png');
      for (let i = 0; i < 2; i++) {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await wait(500);
      }

      /*
       * Can a recommendation's X actually be clicked? Read-only: find a visible plate, ask the page
       * what element is under the centre of its X, and check the bridge has the channel it calls.
       * Nothing is clicked, so nothing is written.
       */
      const probe = await win.webContents.executeJavaScript(`(() => {
        const btn = [...document.querySelectorAll('.phantom-plate')]
          .filter((p) => getComputedStyle(p).visibility === 'visible')
          .map((p) => p.querySelector('.phantom-btn.no'))
          .find((b) => { if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
        if (!btn) return { found: false, plates: document.querySelectorAll('.phantom-plate').length };
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          found: true,
          clickable: !!hit && (hit === btn || btn.contains(hit)),
          topmost: hit ? (hit.className && hit.className.baseVal !== undefined ? hit.className.baseVal : hit.className) || hit.tagName : null,
          dismiss: typeof window.skynet['phantom:dismiss'] === 'function',
          approve: typeof window.skynet['phantom:approve'] === 'function'
        };
      })()`) as { found: boolean; plates?: number; clickable?: boolean; topmost?: string | null; dismiss?: boolean; approve?: boolean };
      console.log(`[smoke] phantom X probe: ${JSON.stringify(probe)}`);

      /*
       * The JARVIS face, drawn from the real frames in assets/avatar/jarvis: at rest, then twice
       * mid-talk. A preview window, so no session and no claude.ai page are involved. It reads
       * frames and writes nothing.
       */
      try {
        const { createPreviewFace } = await import('./services/avatar-window.js');
        const face = createPreviewFace();
        if (face.win.webContents.isLoading()) {
          await new Promise<void>((resolve) => face.win.webContents.once('did-finish-load', () => resolve()));
        }
        face.win.showInactive();
        const shootFace = async (name: string): Promise<void> => {
          const image = await face.win.webContents.capturePage();
          writeFileSync(join(outDir, name), image.toPNG());
          console.log(`[smoke] ${name}  ${image.getSize().width}x${image.getSize().height}`);
        };
        await wait(900);
        await shootFace('07-face-idle.png');
        face.setMood('speaking');
        await wait(170);
        await shootFace('08-face-talk-a.png');
        await wait(230);
        await shootFace('09-face-talk-b.png');
        face.win.close();
      } catch (err) {
        console.log(`[smoke] face preview FAILED: ${(err as Error).message}`);
      }

      // The JARVIS window in every turn state (smoke-hologram.ts). SKYNET_SMOKE_HOLOGRAM=0 skips it.
      if (process.env['SKYNET_SMOKE_HOLOGRAM'] !== '0') {
        const { captureHologramStates } = await import('./smoke-hologram.js');
        await captureHologramStates(outDir);
      }

      /*
       * Every room, whole-board zoom, read-only: descend through the store's own action, capture,
       * come back. Descending reads a board file; it writes nothing.
       */
      try {
        const rooms = await win.webContents.executeJavaScript(
          `(window.__skynetStore?.getState().board?.nodes ?? []).filter((n) => n.kind === 'drive.room').map((n) => n.id)`
        ) as string[];
        for (const id of rooms) {
          await win.webContents.executeJavaScript(`window.__skynetStore.getState().descend(${JSON.stringify(id)})`);
          await wait(1400);
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '0' });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '0' });
          await wait(700);
          await shoot(`room-${id}.png`);
          await win.webContents.executeJavaScript('window.__skynetStore.getState().ascend()');
          await wait(1200);
        }
      } catch (err) {
        console.log(`[smoke] room capture FAILED: ${(err as Error).message}`);
      }
      /*
       * The chrome layout audit (William: "check ui elements don't overlap or obscure each other").
       * At four window sizes and in several panel states, a read-only probe measures every docked
       * chrome panel and logs each pair that intersects and each panel pushed off screen. Panels are
       * opened through keys and store actions that only change renderer state: nothing is written.
       * SKYNET_SMOKE_LAYOUT=0 skips it.
       */
      const layoutProbe = `(() => {
          const CHROME = ['.breadcrumb', '.hud:not(.hud-measure)', '.usage-meter', '.left-stack', '.minimap', '.toasts', '.inspector', '.look-panel', '.help', '.notif-panel', '.hud-more-panel'];
          const MODALS = ['.keys-panel', '.mailbox', '.explorer', '.palette', '.ingest', '.sysmon', '.summon-panel', '.plan-dialog', '.cmdk', '.settings-panel', '.about-panel', '.firstrun'];
          const vis = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 ? r : null; };
          const grab = (list) => { const out = []; for (const s of list) document.querySelectorAll(s).forEach((el) => { const r = vis(el); if (r) out.push({ s, el, r }); }); return out; };
          const chrome = grab(CHROME);
          const modals = grab(MODALS);
          const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
          const overlaps = [];
          for (let i = 0; i < chrome.length; i++) for (let j = i + 1; j < chrome.length; j++) {
            const A = chrome[i], B = chrome[j];
            if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
            if (hit(A.r, B.r)) overlaps.push(A.s + ' x ' + B.s);
          }
          const offscreen = [...chrome, ...modals].filter(({ r }) => r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1).map(({ s }) => s);
          // A panel whose own content runs past its edge. The usage meter's header lost its fold
          // arrow that way at iPhone width, and no overlap check could see it.
          const CLIP = ['.breadcrumb', '.hud:not(.hud-measure)', '.usage-meter .usage-head-row', '.left-stack .dock', '.jarvis-dock'];
          const clipped = [];
          for (const s of CLIP) document.querySelectorAll(s).forEach((el) => {
            const r = vis(el);
            if (!r) return;
            for (const child of el.children) {
              const c = vis(child);
              if (c && (c.right > r.right + 1 || c.left < r.left - 1)) { clipped.push(s); return; }
            }
          });
          // A control too small to hit (2026-09-27, William: "a lot of the buttons and UI elements are
          // squashed"): under 24 CSS px at ui-scale 1, i.e. 24 x --ui-scale, in either direction.
          const unit = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
          const HIT = ['.breadcrumb', '.hud:not(.hud-measure)', '.hud-more-panel', '.usage-meter', '.left-stack', '.minimap', '.inspector', '.look-panel', '.help'];
          const name = (b) => (b.tagName.toLowerCase() + (b.classList[0] ? '.' + b.classList[0] : '') + ' "' + ((b.getAttribute('aria-label') || b.textContent || b.getAttribute('title') || '').trim().slice(0, 18)) + '"');
          const undersized = [];
          for (const s of HIT) document.querySelectorAll(s).forEach((root) => {
            if (!vis(root)) return;
            root.querySelectorAll('button, select, [role="button"]').forEach((b) => {
              const r = vis(b);
              if (!r) return;
              if (r.height < 24 * unit - 0.5 || r.width < 24 * unit - 0.5) {
                const line = s + ' ' + name(b) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
                if (!undersized.includes(line)) undersized.push(line);
              }
            });
          });
          // A scrolling panel whose content is wider than it: a sideways scrollbar, and something cut.
          for (const s of ['.look-panel', '.inspector']) document.querySelectorAll(s).forEach((panel) => {
            if (!vis(panel) || panel.scrollWidth <= panel.clientWidth + 1) return;
            const edge = panel.getBoundingClientRect().left + panel.clientWidth;
            let worst = null;
            panel.querySelectorAll('*').forEach((el) => {
              const r = el.getBoundingClientRect();
              // Its box past the edge, or its own content spilling out of a box that is not.
              const spill = el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' ? r.left + el.scrollWidth : r.right;
              // >= so the deepest of a chain spilling by the same amount is the one named.
              if (r.width > 0 && spill > edge + 1 && (!worst || spill >= worst.r)) worst = { r: spill, el };
            });
            const label = (el) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : '');
            const path = worst ? [worst.el.parentElement?.parentElement, worst.el.parentElement, worst.el].filter(Boolean).map(label).join(' > ') : '';
            const kids = worst ? [...worst.el.children].map((c) => { const r = c.getBoundingClientRect(); return label(c) + '@' + Math.round(r.left - edge) + '+' + Math.round(r.width) + '/' + c.scrollWidth; }).join(' ') : '';
            clipped.push(s + ' wider than itself' + (worst ? ' at ' + path + ' (+' + Math.round(worst.r - edge) + ' px; cw ' + worst.el.clientWidth + ' sw ' + worst.el.scrollWidth + '; ' + kids + ')' : ''));
          });
          return { view: innerWidth + 'x' + innerHeight, present: chrome.map((c) => c.s), modals: modals.map((m) => m.s), overlaps, offscreen, clipped, undersized };
        })()`;
      // The same probe audits the phone and tablet windows further down (docs/08).
      if (process.env['SKYNET_SMOKE_LAYOUT'] !== '0') {
        const key = (k: string, code: string, shift = false): string =>
          `window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, code: ${JSON.stringify(code)}, shiftKey: ${shift}, bubbles: true }));`;
        const run = (js: string): Promise<unknown> => win.webContents.executeJavaScript(js).catch((err: Error) => `ERR ${err.message}`);
        const reset = async (): Promise<void> => {
          await run(`(() => { const s = window.__skynetStore?.getState(); if (!s) return; s.select(null); s.setMailboxOpen(false); s.setPaletteOpen(false); s.setCommandPaletteOpen?.(false); s.setSettingsOpen?.(false); s.setNotificationsOpen?.(false); s.setAboutOpen?.(false); s.setKeysOpen?.(false); s.setLookOpen?.(false); for (const t of s.toasts) s.dismissToast(t.id); if (window.__probeSessions) { window.__skynetStore.setState({ sessions: window.__probeSessions }); window.__probeSessions = null; } window.__skynetAway?.setState({ reportAvailable: false }); if (document.querySelector('.usage-meter .usage-drawer')) document.querySelector('.usage-meter .usage-head-row')?.click(); })()`);
          // Local panels (LOOK, keys) close on Escape; Escape at the root with nothing selected is a no-op.
          await run(key('Escape', 'Escape'));
          await run(key('Escape', 'Escape'));
          await wait(150);
        };
        const states: { name: string; setup: string }[] = [
          { name: 'base', setup: '' },
          {
            name: 'inspector-toasts',
            setup: `(() => { const s = window.__skynetStore.getState(); const n = s.board.nodes.find((x) => x.kind === 'agent.code') ?? s.board.nodes[0]; s.select(n.id); s.toast('ok', 'LAYOUT PROBE - FIRST TOAST'); s.toast('warn', 'LAYOUT PROBE - A LONGER WARNING TOAST THAT WRAPS ACROSS SEVERAL LINES OF THE CHROME'); s.toast('fault', 'LAYOUT PROBE - FAULT'); })()`
          },
          { name: 'look-inspector', setup: `(() => { const s = window.__skynetStore.getState(); const n = s.board.nodes.find((x) => x.kind === 'agent.code') ?? s.board.nodes[0]; s.select(n.id); })(); ${key('l', 'KeyL')}` },
          { name: 'usage-expanded', setup: `(() => { const h = document.querySelector('.usage-head-row, .usage-head'); if (h) h.click(); })()` },
          { name: 'keys', setup: key('?', 'Slash', true) },
          { name: 'mailbox', setup: `window.__skynetStore.getState().setMailboxOpen(true)` },
          { name: 'explorer', setup: `(() => { const s = window.__skynetStore.getState(); const n = s.board.nodes.find((x) => x.kind === 'store.explorer'); if (n) void s.openNode(n.id); })()` },
          // Three running sessions in the dock: renderer state only, put back by reset(). Nothing is launched.
          {
            name: 'dock-3',
            setup: `(() => { const s = window.__skynetStore.getState(); window.__probeSessions = s.sessions; const now = new Date().toISOString(); window.__skynetStore.setState({ sessions: [1, 2, 3].map((i) => ({ id: 'probe-' + i, boardId: s.boardId, nodeId: (s.board.nodes[i] ?? s.board.nodes[0]).id, nodeName: 'LAYOUT PROBE SESSION ' + i, cwd: 'C:/dev', mode: 'popout', resumed: i === 2, startedAt: now, state: 'running' })) }); })()`
          },
          { name: 'away-chip', setup: `window.__skynetAway?.setState({ reportAvailable: true, view: 'hidden' })` },
          { name: 'edge-inspector', setup: `(() => { const s = window.__skynetStore.getState(); const e = s.board.edges[0]; if (e) s.selectEdge(e.id); })()` },
          { name: 'notifications', setup: `(() => { const s = window.__skynetStore.getState(); s.toast('ok', 'LAYOUT PROBE - SAVED'); s.toast('fault', 'LAYOUT PROBE - A FAULT THAT FADED'); s.setNotificationsOpen(true); })()` },
          { name: 'palette', setup: `window.__skynetStore.getState().setCommandPaletteOpen(true)` },
          { name: 'settings', setup: `window.__skynetStore.getState().setSettingsOpen(true)` },
          { name: 'about', setup: `window.__skynetStore.getState().setAboutOpen(true)` },
          // The node editor (F2) and LOOK's SYSTEM section: renderer state only, nothing is saved.
          { name: 'node-editor', setup: `(() => { const s = window.__skynetStore.getState(); const n = s.board.nodes.find((x) => x.kind === 'agent.code') ?? s.board.nodes[0]; s.beginEdit(n.id); })()` },
          { name: 'look-system', setup: `${key('l', 'KeyL')} setTimeout(() => { const b = [...document.querySelectorAll('.look-panel .look-section')].find((x) => /SYSTEM/i.test(x.textContent || '')); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); setTimeout(() => b?.scrollIntoView({ block: 'start' }), 60); }, 120);` }
        ];
        const sizes: [number, number][] = [[1280, 720], [1584, 961], [1920, 1080], [1024, 768]];
        const before = win.getContentSize();
        const summary: string[] = [];
        const small: string[] = [];
        if (await run(`Boolean(document.querySelector('.firstrun'))`) === true) {
          await run(`document.documentElement.classList.remove('smoke-capture')`);
          await wait(150);
          await shoot('L-first-run.png');
          await run(`document.documentElement.classList.add('smoke-capture')`);
        }
        /*
         * Every size at the machine's own chrome scale, then the few states that stress the chrome at
         * the UI scale setting's 2x and 3x (2026-09-27). The scale is set in the renderer's store only
         * (setDisplayScale), so settings.json is never written, and it is put back after.
         */
        const scaleSet = (scale: string): Promise<unknown> => run(`(() => { const s = window.__skynetStore?.getState(); s?.setDisplayScale?.(s.osScaleFactor, ${scale}); })()`);
        const SCALED = new Set(['base', 'inspector-toasts', 'look-inspector', 'edge-inspector', 'node-editor', 'look-system', 'dock-3']);
        const passes: { w: number; h: number; scale: 'auto' | 2 | 3; list: typeof states }[] = [
          ...sizes.map(([w, h]) => ({ w, h, scale: 'auto' as const, list: states })),
          // 2x on a 1440p screen and on a 1080p one; 3x on a 4K one. Each is at least the 960 x 540 of
          // a 1080p screen at 2x in logical pixels. (3x on a 1080p screen is 640 x 360: below the
          // window's own 960 x 640 minimum, and not audited.)
          { w: 2560, h: 1440, scale: 2, list: states.filter((x) => SCALED.has(x.name)) },
          { w: 1920, h: 1080, scale: 2, list: states.filter((x) => SCALED.has(x.name)) },
          { w: 3840, h: 2160, scale: 3, list: states.filter((x) => SCALED.has(x.name)) }
        ];
        for (const { w, h, scale, list } of passes) {
          win.setContentSize(w, h);
          await scaleSet(scale === 'auto' ? `'auto'` : String(scale));
          await wait(700);
          const tag = scale === 'auto' ? '' : `x${scale}-`;
          for (const state of list) {
            await reset();
            if (state.setup) await run(state.setup);
            await wait(450);
            const result = await run(layoutProbe) as { view: string; overlaps: string[]; offscreen: string[]; clipped: string[]; undersized: string[] } | string;
            if (typeof result === 'string') { console.log(`[smoke] layout ${w}x${h} ${tag}${state.name}: ${result}`); continue; }
            const line = `[smoke] layout ${result.view} ${tag}${state.name}: overlaps=${JSON.stringify(result.overlaps)} offscreen=${JSON.stringify(result.offscreen)} clipped=${JSON.stringify(result.clipped)}`;
            console.log(line);
            if (result.overlaps.length || result.offscreen.length || result.clipped.length) summary.push(line);
            if (result.undersized.length) {
              const tiny = `[smoke] layout ${result.view} ${tag}${state.name}: undersized=${JSON.stringify(result.undersized)}`;
              console.log(tiny);
              small.push(tiny);
            }
            await shoot(`L-${w}x${h}-${tag}${state.name}.png`);
          }
          // The usage meter toggles on click; put it back before the next size.
          await run(`(() => { const h = document.querySelector('.usage-meter .usage-head-row, .usage-meter .usage-head'); if (h && document.querySelector('.usage-meter.expanded, .usage-meter .usage-projects')) h.click(); })()`);
        }
        await scaleSet(`'auto'`);
        await reset();
        win.setContentSize(before[0] ?? 1584, before[1] ?? 961);
        console.log(`[smoke] layout audit: ${summary.length} state(s) with overlaps or clipping`);
        console.log(`[smoke] hit-size audit: ${small.length} state(s) with a control under 24 px x ui-scale`);

        /*
         * The command palette end to end: type a node that lives in a room, press Enter, and read back
         * where the board went. Descending and selecting are renderer state over read-only loads, as in
         * the room captures above.
         */
        await wait(400);
        const jump = await run(`(async () => {
          const S = window.__skynetStore;
          const pause = (ms) => new Promise((r) => setTimeout(r, ms));
          const root = await window.skynet['board:load']('root');
          const room = root.ok ? root.board.nodes.find((n) => n.kind === 'drive.room' && n.boardFile) : null;
          if (!room) return 'no room on the root board';
          const inner = await window.skynet['board:loadRoom'](room.boardFile);
          if (!inner.ok) return 'the room did not load';
          const target = inner.board.nodes.find((n) => n.kind !== 'note.silk' && n.kind !== 'group.zone' && n.name) ?? inner.board.nodes[0];
          if (!target) return 'the room is empty';
          const roomWord = (inner.board.engraving ?? inner.board.name).split(/\\s+/)[0];
          S.getState().setCommandPaletteOpen(true);
          await pause(500);
          const input = document.querySelector('.cmdk-input');
          if (!input) return 'the palette did not open';
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, target.name + ' ' + roomWord);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await pause(1500);
          const top = document.querySelector('.cmdk-item.active')?.textContent ?? null;
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await pause(2600);
          const s = S.getState();
          return { typed: target.name + ' ' + roomWord, top, wantBoard: inner.board.id, wantNode: target.id, boardId: s.boardId, selectedId: s.selectedId, ok: s.boardId === inner.board.id && s.selectedId === target.id };
        })()`);
        console.log(`[smoke] palette jump: ${JSON.stringify(jump)}`);
        await shoot('L-palette-jump.png');
        for (let i = 0; i < 3; i++) {
          await run('window.__skynetStore.getState().ascend()');
          await wait(900);
        }
        await reset();
      }

      /*
       * Remote (docs/08): the same renderer, served over the remote bridge, in a phone-sized and a
       * tablet-sized window, paired with a one-time code through the real /pair and /ws. A throwaway
       * server on a random port with devices held in memory: nothing is written to William's
       * userData or settings, and remote stays off for his app.
       */
      try {
        const { startRemoteForSmoke } = await import('./services/remote.js');
        const remote = await startRemoteForSmoke(callAsRemote);
        const shots: [string, number, number, string][] = [
          ['10-remote-iphone.png', 390, 844, `#pair=${remote.code}`],
          ['11-remote-ipad.png', 820, 1180, '']
        ];
        for (const [name, width, height, hash] of shots) {
          // Its own in-memory partition: the board window's session refuses all http(s) by design.
          const device = new BrowserWindow({
            width, height, show: false, useContentSize: true,
            webPreferences: { partition: 'remote-smoke', contextIsolation: true, nodeIntegration: false, sandbox: true }
          });
          await device.loadURL(`http://127.0.0.1:${remote.port}/${hash}`);
          device.webContents.setZoomFactor(1);
          device.showInactive();
          let rendered = false;
          for (let i = 0; i < 60 && !rendered; i++) {
            await wait(250);
            rendered = await device.webContents.executeJavaScript(
              "Boolean(document.querySelector('.hud') && /NODES/.test(document.querySelector('.hud').textContent || ''))"
            ) as boolean;
          }
          await wait(800);
          const state = await device.webContents.executeJavaScript(
            "(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); const c = getComputedStyle(e); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height), c.display, c.flexDirection, c.alignItems, c.writingMode].join(' '); };" +
            " return { remote: document.documentElement.dataset.remote === '1', compact: document.documentElement.classList.contains('compact'), gate: Boolean(document.querySelector('.remote-gate')), usage: r('.usage-meter'), row: r('.usage-meter .meter-row'), bar: r('.usage-meter .meter-bar'), stack: r('.left-stack') }; })()"
          ) as { remote: boolean; compact: boolean; gate: boolean };
          const image = await device.webContents.capturePage();
          writeFileSync(join(outDir, name), image.toPNG());
          console.log(`[smoke] ${name}  ${image.getSize().width}x${image.getSize().height}  board rendered over the bridge: ${rendered}  ${JSON.stringify(state)}`);
          const audit = await device.webContents.executeJavaScript(layoutProbe)
            .catch((err: Error) => `ERR ${err.message}`) as { overlaps: string[]; offscreen: string[]; clipped: string[] } | string;
          const verdict = typeof audit === 'string'
            ? audit
            : `overlaps=${JSON.stringify(audit.overlaps)} offscreen=${JSON.stringify(audit.offscreen)} clipped=${JSON.stringify(audit.clipped)}`;
          console.log(`[smoke] layout remote ${name}: ${verdict}`);
          device.destroy();
        }
        await remote.close();
      } catch (err) {
        console.log(`[smoke] remote capture FAILED: ${(err as Error).message}`);
      }

      console.log('[smoke] shots only: stopped before anything that writes');
      return;
    }

    /*
     * Drag the substrate to pan — the gesture, not the keyboard shortcut.
     *
     * At 4x deliberately. The root board is 64x40 tiles = 1024x640 world px, so at 2x it is
     * SMALLER than this viewport and clampCamera centres it: panning at 2x is impossible by
     * design and a drag test there proves nothing. The first version of this test ran at 2x and
     * reported a broken drag that was not broken.
     */
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '4' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '4' });
    await wait(400);
    await shoot('05a-before-drag-4x.png');

    // Drag the substrate. Left button down, a real sequence of moves, then up.
    win.webContents.sendInputEvent({ type: 'mouseDown', x: 900, y: 700, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 12; i++) {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 900 - i * 14, y: 700 - i * 6, button: 'left' });
      await wait(25);
    }
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 900 - 12 * 14, y: 700 - 12 * 6, button: 'left', clickCount: 1 });
    await wait(350);
    await shoot('05b-after-drag-4x.png');

    // Tab to the first node and open the inspector on it, so the capture proves selection,
    // target resolution and the edit interface actually render — not just the substrate.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '3' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '3' });
    await wait(200);
    for (let i = 0; i < 4; i++) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await wait(150);
    }
    await wait(500);
    await shoot('06-selected-inspector.png');

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F2' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F2' });
    await wait(1200);
    await shoot('07-node-editor.png');

    // Close the form again so the next steps are not typing into an input.
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await wait(200);

    /*
     * M4: the artifact cartridge, resolved against the REAL jars in C:/dev/TheStalker.
     * This is the milestone's exit criterion — "the Stalker artifact cartridge shows
     * thestalker-0.4.2.jar / 11m ago" — checked against whatever is actually on disk.
     */
    const artifacts = await win.webContents.executeJavaScript(
      `window.skynet['artifact:resolveBoard']('minecraftos')`
    ) as {
      nodeId: string; fileName: string | null; version: string | null;
      stale: string; lastCommit: string | null;
      target: { state: string; resolved: string | null; matchCount?: number; mtimeMs?: number };
    }[];

    for (const a of artifacts) {
      const age = a.target.mtimeMs
        ? `${Math.round((Date.now() - a.target.mtimeMs) / 60000)}m ago`
        : 'no mtime';
      console.log(
        `[smoke] artifact ${a.nodeId}: ${a.fileName ?? '(none)'}` +
        `${a.version ? ` v${a.version}` : ''} · ${age} · ${a.target.state}` +
        ` · stale=${a.stale}${a.target.matchCount !== undefined ? ` · ${a.target.matchCount} match(es)` : ''}`
      );
    }

    // Drag-out: resolve the file the badge would hand to Windows. Not actually starting the drag
    // -- startDrag needs a live mouse gesture, and once it fires the OS owns the pointer.
    const dragTarget = await win.webContents.executeJavaScript(
      `window.skynet['artifact:resolve']('minecraftos', 'a1_jar_stalker')`
    ) as { target: { resolved: string | null } };
    console.log(`[smoke] drag-out would hand Windows: ${dragTarget.target.resolved ?? '(nothing)'}`);

    // Drop-in ingestion, classified against real paths on this machine.
    const suggestions = await win.webContents.executeJavaScript(
      `window.skynet['ingest:classify'](${JSON.stringify([
        'C:/dev/TheStalker/build/libs/thestalker-0.1.0.jar',
        'C:/dev/TheStalker',
        'C:/definitely/not/here.jar'
      ])})`
    ) as { path: string; kind: string; fields: Record<string, unknown> }[];
    for (const s of suggestions) {
      console.log(`[smoke] drop-in ${s.path} -> ${s.kind}${s.fields['glob'] ? ` glob=${String(s.fields['glob'])}` : ''}`);
    }
    console.log(`[smoke] drop-in ignored the path that does not exist: ${suggestions.length === 2}`);

    // Watchers, with the polling decision reported.
    const watch = await win.webContents.executeJavaScript(
      `window.skynet['watch:board']('minecraftos')`
    ) as { watched: number; polled: number };
    console.log(`[smoke] watching ${watch.watched} director(ies), ${watch.polled} need polling`);

    /*
     * Prove the RESUME mechanism end to end, against the real database, without launching a
     * real Claude Code session.
     *
     * Deliberately not spawning `claude`: that would open a terminal and start a conversation in
     * William's repo, consuming his usage, for a test he did not ask for. What CAN be proved
     * automatically is the part that actually decides resume-vs-fresh — that a conversation id
     * written by one "launch" is the id the NEXT launch resumes, read back through the same
     * database that survives an app restart. The spawn itself is covered by unit tests on
     * launch-args.ts, and by clicking the chip once.
     */
    const { insertSession, claudeSessionIdsForNode } = await import('./services/db.js');
    const { claudeArgs } = await import('./services/launch-args.js');
    const { conversationExists } = await import('./services/conversations.js');
    const { randomUUID } = await import('node:crypto');

    const probeNode = 'smoke_probe_agent';
    const probe = {
      id: probeNode, kind: 'agent.code' as const, name: 'PROBE',
      pos: { x: 0, y: 0 }, cwd: 'C:/dev/SkynetOS', launch: 'popout' as const
    };
    const recordedIds = () => claudeSessionIdsForNode('root', probeNode);
    const firstRealId = () => recordedIds().find((id) => conversationExists(id, 'C:\\dev\\SkynetOS')) ?? null;

    // First launch: SkynetOS mints a conversation id and records it before spawning.
    const first = claudeArgs({
      node: probe,
      storedSessionId: firstRealId(),
      storedIsReal: firstRealId() !== null,
      fresh: false,
      addDirs: []
    });
    insertSession({
      id: randomUUID(),
      node_id: probeNode,
      board_id: 'root',
      kind: 'popout',
      cwd: 'C:/dev/SkynetOS',
      claude_session_id: first.sessionId,
      pid: null,
      started_at: new Date().toISOString()
    });
    console.log(`[smoke] first launch: resumed=${first.resumed} conversation=${first.sessionId.slice(0, 8)} flag=${first.args[0]}`);

    /*
     * Second launch. This used to assert "SAME CONVERSATION ACROSS LAUNCHES" and pass — while
     * every conversation id in the real database was a phantom and `claude --resume` was failing
     * on every click. The test proved the id round-tripped through SQLite, which was never the
     * question. The question is whether the conversation EXISTS, so that is what it checks now.
     */
    const recalled = recordedIds();
    const realId = firstRealId();
    const phantoms = recalled.filter((id) => !conversationExists(id, 'C:\\dev\\SkynetOS'));
    console.log(`[smoke] recorded ids: ${recalled.length}, real on disk: ${realId ? 1 : 0}, phantom: ${phantoms.length}`);

    const second = claudeArgs({
      node: probe,
      storedSessionId: realId,
      storedIsReal: realId !== null,
      fresh: false,
      addDirs: []
    });
    console.log(`[smoke] second launch: resumed=${second.resumed} conversation=${second.sessionId.slice(0, 8)} flag=${second.args[0]}`);
    console.log(`[smoke] REFUSED TO RESUME A CONVERSATION THAT DOES NOT EXIST: ${!second.resumed && second.args[0] === '--session-id'}`);

    // And the copy-able command, which is the escape hatch when the launcher itself is broken.
    const { resumeCommandLine } = await import('./services/launch-args.js');
    console.log(`[smoke] resume command: ${resumeCommandLine('C:/dev/SkynetOS', second.sessionId)}`);

    /*
     * Exercise the session IPC channel and its guards, through the real bridge, without spawning
     * anything. These are the paths a misconfigured board actually hits, and each must produce a
     * legible refusal rather than an exception or a silent no-op.
     */
    const guardJarvis = await win.webContents.executeJavaScript(
      `window.skynet['session:start']('root', 'u1_jarvis', false)`
    ) as { ok: boolean; error?: string };
    console.log(`[smoke] session:start on a non-agent node refused: ${!guardJarvis.ok} — ${guardJarvis.error ?? ''}`);

    const listed = await win.webContents.executeJavaScript(
      `window.skynet['session:list']()`
    ) as unknown[];
    console.log(`[smoke] session:list returned an array: ${Array.isArray(listed)} (${listed.length} live)`);

    const noConversation = await win.webContents.executeJavaScript(
      `window.skynet['session:resumeCommand']('root', 'u2_agent_skynet')`
    ) as string | null;
    console.log(`[smoke] resume command before any launch: ${noConversation === null ? 'null (correct)' : noConversation}`);

    const serviceGuard = await win.webContents.executeJavaScript(
      `window.skynet['service:start']('root', 'u2_agent_skynet')`
    ) as { ok: boolean; error?: string };
    console.log(`[smoke] service:start on a non-service node refused: ${!serviceGuard.ok} — ${serviceGuard.error ?? ''}`);

    /*
     * ── The launch proof ──────────────────────────────────────────────────────────────────────
     *
     * Everything above this line tests the launch WITHOUT launching, and that is exactly how the
     * project shipped a session manager that had never once opened a working terminal. The unit
     * tests were green, the smoke log said SAME CONVERSATION ACROSS LAUNCHES, and every chip on
     * the board was dead.
     *
     * So: opt in with SKYNET_SMOKE_LAUNCH and a real window opens.
     *
     *   terminal  a plain shell on this repo. Proves the whole staged-script and pid-file
     *             machinery end to end, and costs nothing.
     *   agent     a real Claude Code session on U2. Opens a conversation and uses real quota,
     *             which is why it is not the default.
     *
     * Left out of `npm run smoke` because a screenshot run should not litter the desktop with
     * terminals — but it is one env var away whenever this path is touched.
     */
    const launchProof = process.env['SKYNET_SMOKE_LAUNCH'];
    if (launchProof === 'terminal' || launchProof === 'agent') {
      const before = Date.now();
      if (launchProof === 'terminal') {
        const result = await win.webContents.executeJavaScript(
          `window.skynet['terminal:open']('root', 's1_repo_skynet', { elevated: false })`
        ) as { ok: boolean; pid: number | null; cwd: string; scriptFile: string; error?: string };
        console.log(`[smoke] terminal:open ok=${result.ok} pid=${result.pid ?? '-'} cwd=${result.cwd} in ${Date.now() - before}ms`);
        console.log(`[smoke]   script: ${result.scriptFile}`);
        if (!result.ok) console.log(`[smoke]   error: ${result.error ?? ''}`);
        console.log(`[smoke] A REAL TERMINAL OPENED AND REPORTED ITS PID: ${result.ok && result.pid !== null}`);
      } else {
        const nodeId = process.env['SKYNET_SMOKE_LAUNCH_NODE'] ?? 'u2_agent_skynet';
        const result = await win.webContents.executeJavaScript(
          `window.skynet['session:start']('root', ${JSON.stringify(nodeId)}, { fresh: false })`
        ) as { ok: boolean; error?: string; note?: string; session?: { pid: number | null; claudeSessionId: string | null; state: string } };
        console.log(`[smoke] session:start ok=${result.ok} in ${Date.now() - before}ms`);
        console.log(`[smoke]   note: ${result.note ?? result.error ?? ''}`);
        if (result.session) {
          console.log(`[smoke]   pid=${result.session.pid ?? '-'} state=${result.session.state} conversation=${result.session.claudeSessionId ?? '-'}`);
          /*
           * The claim that has to be checked on the OTHER side of the launch.
           *
           * Two different pieces of evidence, because they answer different questions and arrive
           * at very different times:
           *
           *   process   is `claude` running, in this window, on THIS conversation id? Decisive,
           *             and true within seconds of the agent starting. This is the launch.
           *   jsonl     has ~/.claude/projects/<cwd>/<id>.jsonl appeared? That is Claude Code
           *             committing the conversation to disk, which only happens once the first
           *             turn completes — after priming, after reading, possibly after a trust
           *             prompt a human has to answer. Absence proves nothing about the launch.
           *
           * Checking only the jsonl reports a perfectly good launch as a failure, which is its
           * own kind of lying.
           */
          const { execFileSync } = await import('node:child_process');
          const { conversationExists } = await import('./services/conversations.js');
          const id = result.session.claudeSessionId ?? '';

          let running = false;
          for (let i = 0; i < 40 && !running; i++) {
            try {
              const out = execFileSync('powershell.exe', [
                '-NoProfile', '-NonInteractive', '-Command',
                `(Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | Where-Object { $_.CommandLine -like '*${id}*' }).ProcessId`
              ], { encoding: 'utf8', windowsHide: true }).trim();
              running = out.length > 0;
            } catch { /* powershell unavailable; the jsonl check still stands */ }
            if (!running) await wait(500);
          }
          console.log(`[smoke] CLAUDE CODE IS RUNNING ON THIS CONVERSATION: ${running}`);
          console.log(`[smoke]   (conversation committed to disk yet: ${conversationExists(id, 'C:\\dev\\SkynetOS')} — lags the launch by a full turn)`);
        }
      }
    }

    /*
     * Prove ROOM DESCENT: Tab until MinecraftOS is selected, activate it, and confirm the
     * breadcrumb and the board actually changed. Then Backspace back out. This is M2's exit
     * criterion — "click MinecraftOS, descend, see four mod clusters, press Esc, come back" —
     * driven through real key events rather than by calling the store.
     */
    const crumbText = () => win.webContents.executeJavaScript(
      "document.querySelector('.breadcrumb')?.textContent ?? ''"
    ) as Promise<string>;
    const selectedName = () => win.webContents.executeJavaScript(
      "document.querySelector('.inspector .nodename')?.textContent ?? ''"
    ) as Promise<string>;

    let found = false;
    for (let i = 0; i < 14 && !found; i++) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await wait(120);
      found = (await selectedName()).toLowerCase().includes('minecraft');
    }
    console.log(`[smoke] found the MinecraftOS drive by tabbing: ${found}`);

    const crumbBefore = await crumbText();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await wait(250);
    await shoot('11-iris-closing.png');
    await wait(900);
    const crumbAfter = await crumbText();
    const roomNodes = await win.webContents.executeJavaScript(
      "document.querySelector('.hud')?.textContent ?? ''"
    ) as string;
    console.log(`[smoke] descend: "${crumbBefore.trim()}" -> "${crumbAfter.trim()}"  changed=${crumbBefore !== crumbAfter}`);
    console.log(`[smoke] room HUD: ${roomNodes.replace(/\s+/g, ' ').trim().slice(0, 110)}`);
    await shoot('12-inside-minecraftos.png');

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
    await wait(1000);
    const crumbBack = await crumbText();
    console.log(`[smoke] ascend: back to "${crumbBack.trim()}"  returned=${crumbBack === crumbBefore}`);
    await shoot('13-back-at-root.png');

    /*
     * Prove NODE DRAGGING commits a move. Enter Edit Board mode, grab a component, drag it two
     * tiles, drop it, and read the position back out of the board file. This is the other half
     * of "click and drag": panning moves the camera, this moves the data.
     */
    const { readFileSync: readNow } = await import('node:fs');
    const boardPath = join(boardRoot(), 'root.board.json');
    const posOf = (id: string) => {
      const b = JSON.parse(readNow(boardPath, 'utf8')) as { nodes: { id: string; pos: { x: number; y: number } }[] };
      return b.nodes.find((n) => n.id === id)?.pos;
    };

    /*
     * Zoom to 3x and work out where a chosen node actually is on screen.
     *
     * This used to drag the board hard down-right so the camera clamped to 0,0, which made every
     * node's screen position derivable as tile * 16 * zoom. That worked while the board was barely
     * bigger than the window and the components sat near its origin. Tripling every board moved
     * the content to the middle of a 192x120 grid, so the clamp corner is now bare substrate: the
     * harness grabbed empty board, moved nothing, and reported a camera "failure" that was really
     * the harness panning with a drag it thought was a node move.
     *
     * So it no longer assumes. It reads the live camera and converts a real node's real position
     * into a real screen coordinate.
     */
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '3' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: '3' });
    await wait(300);

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'e' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'e' });
    await wait(400);
    await shoot('08-edit-board-mode.png');

    /*
     * Assumption-free: snapshot every node position, drag from the middle of the viewport,
     * then report which node actually moved and by how much. An earlier version of this test
     * computed a grab coordinate from an assumed camera position, grabbed a different node than
     * it named, and would have reported a false failure.
     */
    const allPos = () => {
      const b = JSON.parse(readNow(boardPath, 'utf8')) as { nodes: { id: string; pos: { x: number; y: number } }[] };
      return new Map(b.nodes.map((n) => [n.id, `${n.pos.x},${n.pos.y}`]));
    };

    /*
     * ── The camera must not move when a node does ────────────────────────────────────────────
     *
     * William: "as of now re-arranging the board snaps back to the default camera position each
     * time a node is moved." The cause was BoardCanvas keying its init effect on `props.board`,
     * so every mutation destroyed and rebuilt the whole Pixi application — camera, zoom, mosaics
     * and router with it.
     *
     * So this pans somewhere deliberately non-default FIRST, and asserts the camera is still
     * there after the drop. Without the pan the test would pass at 0,0 by accident, which is
     * exactly the value the bug reset to.
     */
    /*
     * ── Dragging, for real ───────────────────────────────────────────────────────────────────
     *
     * `win.webContents.sendInputEvent({ type: 'mouseDown' })` does NOT produce a `pointerdown`.
     * BoardCanvas listens for pointer events — that is what gives it capture and what lets a drag
     * that leaves the window still finish — so every mouse drag this harness has "performed" since
     * that change landed on nothing at all. The screenshots named `09-drag-ghost.png` were of a
     * board with no drag in progress, and nobody noticed, because the only assertion was "did a
     * node move", which a broken harness and a broken app both answer the same way.
     *
     * Real hardware produces both. `sendInputEvent` produces only the mouse half. So the harness
     * dispatches PointerEvents in the page instead: same listeners, same handlers, same code path
     * a mouse takes. They are `isTrusted: false`, which nothing in the renderer tests for.
     *
     * `pointerdown` goes to the canvas; `pointermove` and `pointerup` go to `window`, because that
     * is where BoardCanvas listens for them — see the comment there about drags released
     * off-canvas never delivering `pointerup`.
     */
    const pointerDrag = async (from: { x: number; y: number }, to: { x: number; y: number }, steps = 12): Promise<void> => {
      await win.webContents.executeJavaScript(`
        (async () => {
          const canvas = document.querySelector('canvas');
          if (!canvas) throw new Error('no canvas in the page');
          const ev = (type, x, y, target) => target.dispatchEvent(new PointerEvent(type, {
            pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
            clientX: x, clientY: y, bubbles: true, cancelable: true
          }));
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          ev('pointerdown', ${from.x}, ${from.y}, canvas);
          for (let i = 1; i <= ${steps}; i++) {
            const t = i / ${steps};
            ev('pointermove', ${from.x} + (${to.x} - ${from.x}) * t, ${from.y} + (${to.y} - ${from.y}) * t, window);
            await wait(25);
          }
          ev('pointerup', ${to.x}, ${to.y}, window);
        })()
      `);
    };

    const cameraNow = async (): Promise<string> => {
      // Read the live value the ticker publishes, not the HUD — see BoardCanvas.
      const cam = await win.webContents.executeJavaScript(
        "JSON.stringify(window.__skynetCamera ?? null)"
      ) as string;
      const parsed = JSON.parse(cam) as { x: number; y: number } | null;
      return parsed ? `${parsed.x},${parsed.y}` : '?';
    };

    /*
     * A short pan, not a long one. The point is only to be somewhere the bug's reset value is not,
     * and the camera now ARRIVES framed on the board's content rather than at 0,0 — so a nine
     * hundred millisecond pan at full ramp speed sails clean off the components and leaves nothing
     * under the grab point.
     */
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'd' });
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 's' });
    await wait(250);
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'd' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 's' });
    await wait(400);
    const cameraBefore = await cameraNow();
    console.log(`[smoke] panned away from the origin: CAM ${cameraBefore}`);

    const posBefore = allPos();

    /*
     * Which node can we actually grab, and where is it on screen right now?
     *
     * Three assumptions used to live here and every one of them has now been wrong:
     *
     *   1. "The camera is clamped to 0,0, so a node's screen position is tile * 16 * zoom."
     *      Tripling every board moved the content to the middle of a 192x120 grid, so the clamp
     *      corner became bare substrate and the harness dragged empty board.
     *   2. "win.getContentSize() is the coordinate space sendInputEvent uses." It is not. The OS
     *      reports scaleFactor 2, so main sees 1267x717 while the page — and every input event —
     *      is 2534x1434.
     *   3. "A node in the middle of the window is clickable." The usage meter, minimap, breadcrumb
     *      and inspector are DOM chrome drawn OVER the canvas. A mousedown on the minimap is a
     *      camera JUMP, which looks exactly like the camera-reset bug this section exists to catch.
     *
     * The fix for all three is to stop reasoning about the window from outside it. The page knows
     * where its own camera is, how big it is, and what is on top at any point — so it picks the
     * target, and `document.elementFromPoint` is the arbiter of "clickable" rather than a guess
     * about which margins the chrome occupies.
     */
    const liveBoard = JSON.parse(readNow(boardPath, 'utf8')) as {
      nodes: { id: string; kind: string; pos: { x: number; y: number }; footprint?: { w: number; h: number } }[]
    };
    const grabbableNodes = liveBoard.nodes
      .filter((n) => n.kind !== 'note.silk' && n.kind !== 'group.zone' && !n.kind.startsWith('decor.'))
      // A drive descends when clicked, so its drag competes with another gesture. Grab anything else.
      .filter((n) => n.kind !== 'drive.room')
      .map((n) => {
        const fp = n.footprint ?? DEFAULT_FOOTPRINT[n.kind as NodeKind] ?? { w: 2, h: 2 };
        return { id: n.id, wx: (n.pos.x + fp.w / 2) * 16, wy: (n.pos.y + fp.h / 2) * 16 };
      });

    const pick = await win.webContents.executeJavaScript(`
      (() => {
        const cam = window.__skynetCamera;
        if (!cam) return JSON.stringify({ error: 'the camera has not published yet' });
        const nodes = ${JSON.stringify(grabbableNodes)};
        const tried = [];
        for (const n of nodes) {
          const x = Math.round((n.wx - cam.x) * cam.zoom);
          const y = Math.round((n.wy - cam.y) * cam.zoom);
          if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
          const el = document.elementFromPoint(x, y);
          const tag = el ? (el.tagName + (el.className ? '.' + String(el.className).split(' ')[0] : '')) : 'none';
          tried.push(n.id + '@' + tag);
          // The board is the only canvas in the page. Anything else on top is chrome.
          if (el && el.tagName === 'CANVAS') {
            return JSON.stringify({ id: n.id, x, y, view: [window.innerWidth, window.innerHeight], cam, tried: tried.length });
          }
        }
        return JSON.stringify({ error: 'every node is under chrome or off screen', tried });
      })()
    `) as string;

    const target = JSON.parse(pick) as
      { id: string; x: number; y: number; view: number[]; cam: { x: number; y: number; zoom: number }; tried: number }
      | { error: string; tried?: string[] };

    if ('error' in target) {
      console.log(`[smoke] NO GRABBABLE NODE: ${target.error}${target.tried ? ` (tried ${target.tried.join(', ')})` : ''}`);
    } else {
      console.log(`[smoke] grabbing ${target.id} at ${target.x},${target.y} in a ${target.view.join('x')} view, camera ${target.cam.x},${target.cam.y} @${target.cam.zoom}x`);
    }
    const grabX = 'error' in target ? 700 : target.x;
    const grabY = 'error' in target ? 500 : target.y;

    /*
     * Drag far, not two tiles. A short drag lands on whatever is next door and `canDrop` refuses
     * it — a refused drop and a broken drag both read as "moved 0 nodes", which is the wrong thing
     * to be ambiguous about. Tripling the board left a wide empty margin below and right of the
     * content, so a long drag lands somewhere provably free.
     */
    /*
     * Drag to somewhere provably FREE, not a fixed number of pixels.
     *
     * A fixed offset lands on whatever happens to be next door and `canDrop` refuses the drop. A
     * refused drop and a broken drag both read as "moved 0 node(s)", which is precisely the thing
     * this must not be ambiguous about — it is how a genuinely broken drag hid here for weeks.
     * `findFreeSpaceOnBoard` is the same search the drop-in path uses, so the destination is free
     * by construction and any refusal that still happens is a real one.
     */
    const dragged = 'error' in target ? null : liveBoard.nodes.find((n) => n.id === target.id) ?? null;
    const draggedFp = dragged ? dragged.footprint ?? DEFAULT_FOOTPRINT[dragged.kind as NodeKind] : null;
    const destination = dragged && draggedFp
      ? findFreeSpaceOnBoard(
          JSON.parse(readNow(boardPath, 'utf8')) as Board,
          draggedFp,
          { x: dragged.pos.x + draggedFp.w + 2, y: dragged.pos.y + draggedFp.h + 2 }
        )
      : null;

    const cameraAtDrag = 'error' in target ? null : target.cam;
    const dropPoint = destination && dragged && cameraAtDrag
      ? {
          x: grabX + (destination.x - dragged.pos.x) * 16 * cameraAtDrag.zoom,
          y: grabY + (destination.y - dragged.pos.y) * 16 * cameraAtDrag.zoom
        }
      : { x: grabX + 360, y: grabY + 300 };

    console.log(`[smoke] dragging ${dragged?.id ?? '?'} from tile ${dragged?.pos.x},${dragged?.pos.y} to a free ${destination ? `${destination.x},${destination.y}` : '(none found)'} — screen ${grabX},${grabY} -> ${Math.round(dropPoint.x)},${Math.round(dropPoint.y)}`);

    const ghost = pointerDrag({ x: grabX, y: grabY }, { x: Math.round(dropPoint.x), y: Math.round(dropPoint.y) });
    await wait(200);
    await shoot('09-drag-ghost.png');
    await ghost;
    await wait(800);

    const posAfter = allPos();
    const moved = [...posBefore.entries()].filter(([id, p]) => posAfter.get(id) !== p);
    console.log(`[smoke] node drag moved ${moved.length} node(s): ${moved.map(([id, p]) => `${id} ${p} -> ${posAfter.get(id)}`).join('; ') || 'NONE'}`);
    await shoot('10-after-node-drag.png');

    const cameraAfter = await cameraNow();
    console.log(`[smoke] CAMERA HELD ITS POSITION THROUGH A NODE MOVE: ${cameraAfter === cameraBefore} (${cameraBefore} -> ${cameraAfter})`);

    const undoneMove = await win.webContents.executeJavaScript(`window.skynet['command:undo']()`) as { ok: boolean };
    await wait(500);
    const posRestored = allPos();
    const stillMoved = [...posBefore.entries()].filter(([id, p]) => posRestored.get(id) !== p);
    console.log(`[smoke] node drag undo: ok=${undoneMove.ok} every node back at origin=${stillMoved.length === 0}`);

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'e' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'e' });
    await wait(200);

    // --- prove the edit path end to end, through the real IPC bridge and the real command bus.
    // Screenshots show that the form renders; this shows that saving it changes the file on
    // disk, that the change validates, that a snapshot was taken, and that Ctrl+Z reverses it.
    const { readFileSync } = await import('node:fs');
    // boardRoot() resolves to resources/board when packaged and the repo copy in dev, so the
    // same harness proves the same thing against a real installed build.
    const boardFile = join(boardRoot(), 'root.board.json');
    const MARKER = 'SMOKE TEST MARKER ' + Date.now();
    const before = readFileSync(boardFile, 'utf8');

    const applied = await win.webContents.executeJavaScript(`
      window.skynet['command:apply']({
        command: { type: 'node.update', boardId: 'root', nodeId: 'u2_agent_skynet', patch: { notes: ${JSON.stringify(MARKER)} } },
        actor: 'user',
        label: 'smoke edit'
      })
    `) as { ok: boolean; error?: string; snapshot?: string | null; changed?: unknown[] };

    const afterWrite = readFileSync(boardFile, 'utf8');
    console.log(`[smoke] edit applied: ok=${applied.ok} changed=${applied.changed?.length ?? 0} snapshot=${applied.snapshot ? 'yes' : 'NO'}`);
    console.log(`[smoke] marker written to disk: ${afterWrite.includes(MARKER)}`);
    if (applied.error) console.log(`[smoke] edit error: ${applied.error}`);

    const undone = await win.webContents.executeJavaScript(`window.skynet['command:undo']()`) as { ok: boolean; error?: string };
    const afterUndo = readFileSync(boardFile, 'utf8');
    console.log(`[smoke] undo: ok=${undone.ok} marker gone: ${!afterUndo.includes(MARKER)}`);
    console.log(`[smoke] file byte-identical to before the edit: ${afterUndo === before}`);
    if (undone.error) console.log(`[smoke] undo error: ${undone.error}`);

    // Prove a bad edit is refused rather than written.
    const rejected = await win.webContents.executeJavaScript(`
      window.skynet['command:apply']({
        command: { type: 'node.update', boardId: 'root', nodeId: 'u2_agent_skynet', patch: { pos: { x: 9999, y: 9999 } } },
        actor: 'user', label: 'smoke invalid'
      })
    `) as { ok: boolean; error?: string };
    console.log(`[smoke] off-board move refused: ${!rejected.ok}`);
    console.log(`[smoke] board unchanged by refusal: ${readFileSync(boardFile, 'utf8') === afterUndo}`);

    // Prove deletion cannot happen without explicit approval, even if the caller lies by omission.
    const unapproved = await win.webContents.executeJavaScript(`
      window.skynet['command:apply']({
        command: { type: 'node.delete', boardId: 'root', nodeId: 'j1_github' },
        actor: 'jarvis', label: 'smoke delete without approval'
      })
    `) as { ok: boolean; needsApproval?: boolean };
    console.log(`[smoke] unapproved delete blocked: ${!unapproved.ok} needsApproval=${String(unapproved.needsApproval)}`);
    console.log(`[smoke] board unchanged by blocked delete: ${readFileSync(boardFile, 'utf8') === afterUndo}`);

    /*
     * ── Drawing a trace by hand ──────────────────────────────────────────────────────────────
     *
     * Click one node's edge, click another's, and a trace exists. This drives it the way a mouse
     * does — two real PointerEvents on the canvas at coordinates derived from the live camera —
     * and then reads the board file to see whether an edge actually landed.
     *
     * Back into Edit Board mode first: wiring is gated behind it, because browsing a board
     * involves a lot of clicking near components and a click that starts a trace by accident
     * would be worse than no feature at all.
     */
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'e' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'e' });
    await wait(400);
    const inEditMode = await win.webContents.executeJavaScript(
      `Boolean(document.querySelector('.add-fab')) || /EDIT BOARD/.test(document.body.textContent ?? '')`
    ) as boolean;
    console.log(`[smoke] back in edit mode for the wire test: ${inEditMode}`);
    const wireBoard = JSON.parse(readNow(boardPath, 'utf8')) as {
      nodes: { id: string; kind: string; pos: { x: number; y: number }; footprint?: { w: number; h: number } }[];
      edges: { id: string; from: string; to: string }[];
    };
    const edgesBefore = wireBoard.edges.length;

    const edgePortsOf = (id: string) => {
      const node = wireBoard.nodes.find((n) => n.id === id);
      if (!node) return null;
      const fp = node.footprint ?? DEFAULT_FOOTPRINT[node.kind as NodeKind] ?? { w: 2, h: 2 };
      // The middle of the TOP edge, in world pixels — where ports.ts puts the dot.
      return { wx: (node.pos.x + fp.w / 2) * 16, wy: node.pos.y * 16 };
    };

    // Two nodes the root board does not already connect, so the wire is a new one.
    const connected = new Set(wireBoard.edges.map((e) => `${e.from}|${e.to}`));
    const candidates = wireBoard.nodes.filter(
      (n) => !n.kind.startsWith('decor.') && n.kind !== 'note.silk' && n.kind !== 'group.zone'
    );
    const pair = candidates.flatMap((a) =>
      candidates
        .filter((b) => b.id !== a.id && !connected.has(`${a.id}|${b.id}`) && !connected.has(`${b.id}|${a.id}`))
        .map((b) => [a, b] as const)
    );

    const wired = await win.webContents.executeJavaScript(`
      (async () => {
        const cam = window.__skynetCamera;
        const canvas = document.querySelector('canvas');
        if (!cam || !canvas) return JSON.stringify({ error: 'no camera or canvas' });
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const ev = (type, x, y, target) => target.dispatchEvent(new PointerEvent(type, {
          pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
          clientX: x, clientY: y, bubbles: true, cancelable: true
        }));
        const toScreen = (wx, wy) => ({ x: Math.round((wx - cam.x) * cam.zoom), y: Math.round((wy - cam.y) * cam.zoom) });
        const onScreen = (p) => p.x > 4 && p.y > 4 && p.x < window.innerWidth - 4 && p.y < window.innerHeight - 4;

        /*
         * Hover first, and believe the RENDERER about what lit up.
         *
         * Computing where a port ought to be and clicking there tests the harness's arithmetic,
         * not the feature — and when the two disagree the harness reports a failure that is not
         * real. It did: it aimed at a node's old position and concluded wiring was broken.
         * window.__skynetWire is where the port actually is, according to the code that draws it.
         */
        const probe = async (wx, wy) => {
          const p = toScreen(wx, wy);
          if (!onScreen(p)) return null;
          if (document.elementFromPoint(p.x, p.y)?.tagName !== 'CANVAS') return null;
          ev('pointermove', p.x, p.y, window);
          await wait(30);
          const lit = window.__skynetWire?.hover;
          return lit ? { screen: p, port: lit } : null;
        };

        const ports = ${JSON.stringify(Object.fromEntries(candidates.map((n) => [n.id, edgePortsOf(n.id)])))};
        const tried = [];
        let first = null;

        for (const [id, port] of Object.entries(ports)) {
          if (!port) continue;
          const found = await probe(port.wx, port.wy);
          if (!found) { tried.push(id); continue; }
          if (!first) { first = found; continue; }
          // A second, different node. Draw between them.
          if (found.port.nodeId === first.port.nodeId) continue;

          ev('pointermove', first.screen.x, first.screen.y, window);
          await wait(20);
          ev('pointerdown', first.screen.x, first.screen.y, canvas);
          ev('pointerup', first.screen.x, first.screen.y, window);
          await wait(20);
          ev('pointermove', found.screen.x, found.screen.y, window);
          await wait(20);
          ev('pointerdown', found.screen.x, found.screen.y, canvas);
          ev('pointerup', found.screen.x, found.screen.y, window);
          return JSON.stringify({ from: first.port.nodeId, to: found.port.nodeId });
        }
        return JSON.stringify({ error: 'fewer than two ports lit anywhere on screen', tried: tried.length });
      })()
    `) as string;

    const attempt = JSON.parse(wired) as { from?: string; to?: string; error?: string };

    /*
     * Poll, do not sleep.
     *
     * A fixed wait was 700ms and the round trip — IPC, command bus, schema validation, snapshot,
     * disk write — sometimes took longer. The harness then read the OLD edge count, reported a
     * failure the app had not committed, and skipped its own cleanup because the count had not
     * changed. So a passing feature looked broken AND left a stray trace in William's board file.
     * Waiting for the thing to happen is both more honest and faster when it happens quickly.
     */
    const edgeCount = (): number => (JSON.parse(readNow(boardPath, 'utf8')) as { edges: unknown[] }).edges.length;
    let edgesAfter = edgesBefore;
    for (let i = 0; i < 30 && edgesAfter === edgesBefore; i++) {
      await wait(100);
      edgesAfter = edgeCount();
    }

    console.log(`[smoke] wire attempt: ${attempt.error ?? `${attempt.from} -> ${attempt.to}`}`);
    console.log(`[smoke] A TRACE WAS DRAWN BY HAND: ${edgesAfter === edgesBefore + 1} (${edgesBefore} -> ${edgesAfter} traces)`);
    await shoot('14-wire-drawn.png');

    /*
     * Put the board back. This harness runs against the REAL board/ in development, so anything it
     * creates and does not remove is a component William finds on his board tomorrow with no idea
     * where it came from.
     */
    if (edgesAfter > edgesBefore) {
      await win.webContents.executeJavaScript(`window.skynet['command:undo']()`);
      let edgesUndone = edgesAfter;
      for (let i = 0; i < 20 && edgesUndone !== edgesBefore; i++) {
        await wait(100);
        edgesUndone = edgeCount();
      }
      console.log(`[smoke] and undone, leaving the board as it was: ${edgesUndone === edgesBefore}`);
    }

    /*
     * ── The resize handle still works with wiring on ─────────────────────────────────────────
     *
     * Reported: "i'm having trouble scaling nodes because of the wire creation ui, instead of
     * scaling it always tried to create a wire instead."
     *
     * The handle is in the node's bottom-right CORNER, which is where the east and south edges
     * meet, and ports are hit-tested along a whole edge — so wiring, which runs first, took every
     * press on the handle. This selects a node, grabs its handle, drags, and reads the footprint
     * back out of the board file.
     */
    const resizeTarget = (JSON.parse(readNow(boardPath, 'utf8')) as {
      nodes: { id: string; kind: string; pos: { x: number; y: number }; footprint?: { w: number; h: number } }[]
    }).nodes.find((n) => n.id === 'u2_agent_skynet');

    if (resizeTarget) {
      const fpBefore = resizeTarget.footprint ?? DEFAULT_FOOTPRINT[resizeTarget.kind as NodeKind];
      const resized = await win.webContents.executeJavaScript(`
        (async () => {
          const cam = window.__skynetCamera;
          const canvas = document.querySelector('canvas');
          if (!cam || !canvas) return JSON.stringify({ error: 'no camera or canvas' });
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const ev = (type, x, y, target) => target.dispatchEvent(new PointerEvent(type, {
            pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1,
            clientX: x, clientY: y, bubbles: true, cancelable: true
          }));
          const toScreen = (wx, wy) => ({ x: Math.round((wx - cam.x) * cam.zoom), y: Math.round((wy - cam.y) * cam.zoom) });

          // Select it by clicking its middle — the handle only exists on the selected node.
          const centre = toScreen(${(resizeTarget.pos.x + fpBefore.w / 2) * 16}, ${(resizeTarget.pos.y + fpBefore.h / 2) * 16});
          if (document.elementFromPoint(centre.x, centre.y)?.tagName !== 'CANVAS') {
            return JSON.stringify({ error: 'the node is not clickable where it should be' });
          }
          ev('pointerdown', centre.x, centre.y, canvas);
          ev('pointerup', centre.x, centre.y, window);
          await wait(200);

          // The handle: an 8 world-px square inside the node's bottom-right corner.
          const corner = toScreen(${(resizeTarget.pos.x + fpBefore.w) * 16 - 4}, ${(resizeTarget.pos.y + fpBefore.h) * 16 - 4});
          ev('pointermove', corner.x, corner.y, window);
          await wait(60);
          // Nothing may light there. A port under the handle IS the bug.
          const litOnHandle = window.__skynetWire?.hover ?? null;

          ev('pointerdown', corner.x, corner.y, canvas);
          for (let i = 1; i <= 10; i++) {
            ev('pointermove', corner.x + i * 12, corner.y + i * 8, window);
            await wait(20);
          }
          ev('pointerup', corner.x + 120, corner.y + 80, window);
          return JSON.stringify({ litOnHandle, wiring: window.__skynetWire?.wiring ?? null });
        })()
      `) as string;

      const outcome = JSON.parse(resized) as { litOnHandle?: unknown; wiring?: string | null; error?: string };
      const footprintOfNow = (): { w: number; h: number } => {
        const node = (JSON.parse(readNow(boardPath, 'utf8')) as {
          nodes: { id: string; kind: string; footprint?: { w: number; h: number } }[]
        }).nodes.find((n) => n.id === 'u2_agent_skynet');
        return node?.footprint ?? DEFAULT_FOOTPRINT[(node?.kind ?? 'agent.code') as NodeKind];
      };

      let fpAfter = footprintOfNow();
      for (let i = 0; i < 30 && fpAfter.w === fpBefore.w && fpAfter.h === fpBefore.h; i++) {
        await wait(100);
        fpAfter = footprintOfNow();
      }

      console.log(`[smoke] handle hover lit a wire port: ${outcome.litOnHandle ? 'YES — THE BUG IS BACK' : 'no'}${outcome.error ? ` (${outcome.error})` : ''}`);
      console.log(`[smoke] A NODE STILL RESIZES WITH WIRING ON: ${fpAfter.w !== fpBefore.w || fpAfter.h !== fpBefore.h} (${fpBefore.w}x${fpBefore.h} -> ${fpAfter.w}x${fpAfter.h})`);

      if (fpAfter.w !== fpBefore.w || fpAfter.h !== fpBefore.h) {
        await win.webContents.executeJavaScript(`window.skynet['command:undo']()`);
        let restored = footprintOfNow();
        for (let i = 0; i < 20 && (restored.w !== fpBefore.w || restored.h !== fpBefore.h); i++) {
          await wait(100);
          restored = footprintOfNow();
        }
        console.log(`[smoke] and undone: ${restored.w === fpBefore.w && restored.h === fpBefore.h}`);
      }
    }

    /*
     * ── JARVIS Prime's tool surface, end to end ──────────────────────────────────────────────
     *
     * Spawns the REAL tools/skynet-mcp.mjs the way Claude Code will, pointed at the REAL control
     * file this run just wrote, and drives it over stdio. Nothing is stubbed: the call crosses the
     * MCP protocol, the named pipe, `callAsAgent`, the handler table and the board store, and the
     * board that comes back is the one on disk.
     *
     * The unit test proves the proxy forwards. Only this proves the two halves find each other —
     * which is the part that silently breaks when a path, a userData location or a packaging rule
     * changes, and the failure mode is "JARVIS Prime has no tools" with nothing in any log.
     */
    const { spawn: spawnMcp } = await import('node:child_process');
    // programRoot, not getAppPath: in an install the proxy is in resources/, outside app.asar. And
    // the proxy is told which control file is THIS run's, which is in the capture folder.
    const mcp = spawnMcp(process.execPath, [join(programRoot(), 'tools', 'skynet-mcp.mjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', SKYNET_CONTROL_FILE: controlFile() },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const mcpCall = (id: number, method: string, params: unknown): Promise<Record<string, unknown>> =>
      new Promise((resolveCall, rejectCall) => {
        const timer = setTimeout(() => rejectCall(new Error(`no answer to ${method}`)), 15_000);
        let acc = '';
        const onData = (chunk: Buffer): void => {
          acc += chunk.toString('utf8');
          for (const line of acc.split('\n')) {
            if (!line.trim()) continue;
            let message: { id?: number; result?: Record<string, unknown>; error?: unknown };
            try { message = JSON.parse(line); } catch { continue; }
            if (message.id !== id) continue;
            clearTimeout(timer);
            mcp.stdout.off('data', onData);
            if (message.error) rejectCall(new Error(JSON.stringify(message.error)));
            else resolveCall(message.result ?? {});
            return;
          }
        };
        mcp.stdout.on('data', onData);
        mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    try {
      const hello = await mcpCall(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
      console.log(`[smoke] skynet-mcp handshake: ${(hello['serverInfo'] as { name: string } | undefined)?.name ?? 'NONE'}`);

      const tools = await mcpCall(2, 'tools/list', {});
      const toolNames = (tools['tools'] as { name: string }[]).map((t) => t.name);
      console.log(`[smoke] skynet-mcp offers ${toolNames.length} tools including session_start: ${toolNames.includes('session_start')}`);

      const read = await mcpCall(3, 'tools/call', { name: 'board_read', arguments: { boardId: 'root' } });
      const payload = JSON.parse((read['content'] as { text: string }[])[0]!.text) as { ok?: boolean; board?: { nodes: unknown[] } };
      console.log(`[smoke] JARVIS PRIME READ THE LIVE BOARD OVER MCP: ${payload.ok === true} (${payload.board?.nodes.length ?? 0} nodes)`);

      // The gate, from the outside. An agent must not be able to reach a settings write.
      const refused = await mcpCall(4, 'tools/call', { name: 'node_delete', arguments: { boardId: 'root', nodeId: 'u1_jarvis' } });
      const refusedText = (refused['content'] as { text: string }[])[0]!.text;
      console.log(`[smoke] AN AGENT DELETE STILL NEEDS APPROVAL: ${refusedText.includes('REQUIRES EXPLICIT APPROVAL')}`);
    } catch (err) {
      console.log(`[smoke] skynet-mcp FAILED: ${(err as Error).message}`);
    } finally {
      mcp.kill();
    }

    /*
     * ── A document bound by a URL ────────────────────────────────────────────────────────────
     *
     * William: "many of my word docs are hosted in onedrive so instead of a hard drive directory
     * they have an https address." A file.document is now bound by a path OR a url, and this
     * checks the resolver picks the right one and calls both states healthy — the whole point
     * being that a OneDrive document must not render as a broken footprint.
     */
    const { resolveNodeTarget: resolveOne } = await import('./services/target-resolver.js');
    const docCases = [
      { label: 'url only', node: { id: 'f_url', kind: 'file.document', name: 'NOVEL', pos: { x: 0, y: 0 }, url: 'https://contoso-my.sharepoint.com/personal/w/Documents/Novel.docx' } },
      { label: 'share link', node: { id: 'f_share', kind: 'file.document', name: 'NOVEL', pos: { x: 0, y: 0 }, url: 'https://1drv.ms/w/s!AbCdEf' } },
      { label: 'local OneDrive path', node: { id: 'f_local', kind: 'file.document', name: 'NOVEL', pos: { x: 0, y: 0 }, path: `${(process.env['OneDrive'] ?? '').split(String.fromCharCode(92)).join('/')}/Attachments/GRN SCRN.docx` } },
      { label: 'no binding', node: { id: 'f_none', kind: 'file.document', name: 'NOVEL', pos: { x: 0, y: 0 } } }
    ];
    for (const { label, node } of docCases) {
      const t = resolveOne(node as unknown as Parameters<typeof resolveOne>[0]);
      console.log(`[smoke] document (${label}): state=${t.state} kind=${t.kind ?? '-'} ${t.detail ?? ''}`);
    }

    /*
     * ── Launching what CreateProcess cannot ──────────────────────────────────────────────────
     *
     * Reported: "exe nodes show a message but don't launch a game." The node pointed at a .lnk,
     * and `spawn` answers EFTYPE for one. This makes a harmless shortcut — to `cmd /c exit` —
     * launches it through the real code path, and checks it actually ran. Deliberately NOT the
     * user's Minecraft shortcut: a smoke run must not open a game on somebody's desktop.
     */
    const { existsSync: existsNow, rmSync: rmNow } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const probeDir = tmpdir();
    const probeLnk = join(probeDir, 'skynet-smoke.lnk');
    const probeFlag = join(probeDir, 'skynet-smoke-ran.txt');
    try { rmNow(probeFlag, { force: true }); } catch { /* nothing to remove */ }

    const { spawnSync: spawnNow } = await import('node:child_process');
    spawnNow('powershell.exe', ['-NoProfile', '-Command',
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${probeLnk}'); ` +
      `$s.TargetPath = "$env:SystemRoot" + [char]92 + 'system32' + [char]92 + 'cmd.exe'; ` +
      `$s.Arguments = '/c echo ran > "${probeFlag}"'; $s.Save()`
    ], { windowsHide: true });

    if (existsNow(probeLnk)) {
      const { openTarget: openOne } = await import('./services/shell-opener.js');
      const probeNode = {
        id: 'f_smoke_lnk', kind: 'file.exe', name: 'SMOKE SHORTCUT',
        pos: { x: 0, y: 0 }, path: probeLnk.split(String.fromCharCode(92)).join('/'),
        // The user's own "stop asking" flag, so this exercises the no-dialog path too. A smoke run
        // cannot answer a modal.
        confirmBeforeLaunch: false
      };
      const launched = await openOne(probeNode as unknown as Parameters<typeof openOne>[0], 'user');
      for (let i = 0; i < 30 && !existsNow(probeFlag); i++) await wait(100);
      console.log(`[smoke] .lnk launch: ok=${launched.ok} — ${launched.action}${launched.error ? ` (${launched.error})` : ''}`);
      console.log(`[smoke] A SHORTCUT ACTUALLY RAN: ${existsNow(probeFlag)}`);

      /*
       * The agent path is NOT exercised here. It raises a modal by design — that is the whole
       * point of it — and a headless capture has nobody to answer one, so calling it hangs the run
       * forever with no output. It is guarded structurally in test/windows-aliases.test.ts instead.
       */

      try { rmNow(probeLnk, { force: true }); rmNow(probeFlag, { force: true }); } catch { /* leave it */ }
    } else {
      console.log('[smoke] .lnk launch: could not create the probe shortcut');
    }

    /*
     * ── Can Electron main spawn PowerShell at all? ───────────────────────────────────────────
     *
     * The elevated launch path is `spawn('powershell.exe', ..., { detached, stdio: 'ignore' })`,
     * and this project has been bitten before by exactly that shape: Electron main is a
     * GUI-subsystem process with no console, and spawning a console app from it detached once
     * opened nothing at all, silently. `stdio: 'ignore'` means a failure there is invisible.
     *
     * This runs the same spawn with a command that writes a marker file, and NO `-Verb RunAs`, so
     * it isolates "can we run PowerShell" from "can we elevate" without raising a UAC prompt in a
     * headless capture.
     */
    /*
     * ── A console helper must not be detached ────────────────────────────────────────────────
     *
     * The bug behind "launch as administrator shows a message and nothing happens". On Windows
     * `detached: true` sets DETACHED_PROCESS, the child gets no console, and Electron main — a
     * GUI-subsystem process — has none to inherit. A console application started that way does not
     * run, and `stdio: 'ignore'` guarantees nobody finds out.
     *
     * This proves the premise from inside main, where it actually matters, using a marker file and
     * no UAC prompt. If `detached: true` ever starts working, this says so rather than leaving a
     * defensive `detached: false` in the launch path with nothing to justify it.
     */
    const { spawn: spawnPs } = await import('node:child_process');
    const psMarker = (flag: string) => `Set-Content -Path '${flag}' -Value 'ran'`;

    const ranWith = async (label: string, detached: boolean): Promise<boolean> => {
      const flag = join(tmpdir(), `skynet-ps-${detached ? 'det' : 'att'}.txt`);
      try { rmNow(flag, { force: true }); } catch { /* nothing to remove */ }
      const c = spawnPs('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psMarker(flag)],
        { detached, stdio: 'ignore', windowsHide: true });
      if (detached) c.unref();
      for (let n = 0; n < 40 && !existsNow(flag); n++) await wait(100);
      const ran = existsNow(flag);
      try { rmNow(flag, { force: true }); } catch { /* leave it */ }
      console.log(`[smoke]   powershell ${label}: ${ran ? 'ran' : 'DID NOT RUN'}`);
      return ran;
    };

    const attached = await ranWith('attached  ', false);
    const detachedRan = await ranWith('detached  ', true);
    console.log(`[smoke] A CONSOLE HELPER RUNS ONLY WHEN NOT DETACHED: ${attached && !detachedRan}`);

    /*
     * ── Logos keep their own shape ───────────────────────────────────────────────────────────
     *
     * Reported: "make it so that icons crop to the input image size so it doesn't raster black
     * bars into the logo images." Six of the seven logos on these boards are JPEGs with no alpha,
     * at aspects from 0.8 to 1.83, and every one was being letterboxed into a SQUARE box with a
     * mask-light plate painted under the padding. Mask-light is #16261D — black bars, to anyone
     * looking at the board.
     *
     * The mosaic is the right place to check it: if its output is square for a 785x980 source, the
     * bars are still there whatever the renderer does.
     */
    const { mosaicForNode: mosaicOne } = await import('./services/mosaic.js');
    const rootForLogos = loadBoard('root');
    if (rootForLogos.ok) {
      for (const n of rootForLogos.board.nodes.filter((x) => x.logo)) {
        const m = mosaicOne(rootForLogos.board, n, 'logo');
        const name = (n.logo ?? '').split('/').pop();
        if (!m.ok) { console.log(`[smoke] logo ${n.id}: ${m.error}`); continue; }
        const square = m.width === m.height;
        console.log(`[smoke] logo ${String(name).padEnd(24)} -> ${m.width}x${m.height}${square ? '  (square source)' : '  KEPT ITS SHAPE'}`);
      }
    }

    /*
     * ── Portability ──────────────────────────────────────────────────────────────────────────
     *
     * The boards now spell repo-internal paths as `%SKYNET%/...` so a clone works wherever it
     * lands. This checks the expansion against the real filesystem, and counts what is left
     * absolute — those are genuinely machine-specific and are meant to render broken until the
     * folder exists.
     */
    const { expandPath: expandOne, skynetRoot: rootOne } = await import('./services/target-resolver.js');
    console.log(`[smoke] %SKYNET% = ${rootOne()}`);

    const portableBoard = loadBoard('root');
    if (portableBoard.ok) {
      let portableCount = 0;
      let resolvedCount = 0;
      let absoluteCount = 0;
      const broken: string[] = [];
      for (const n of portableBoard.board.nodes) {
        for (const value of [n.image, n.logo, n.persona, n.path, n.cwd]) {
          if (typeof value !== 'string' || !value) continue;
          if (value.includes('%SKYNET%')) {
            portableCount++;
            const real = expandOne(value);
            if (existsNow(real)) resolvedCount++;
            else broken.push(`${n.id}: ${value} -> ${real}`);
          } else if (/^[A-Za-z]:[\/]/.test(value)) absoluteCount++;
        }
      }
      console.log(`[smoke] EVERY %SKYNET% PATH RESOLVES: ${portableCount > 0 && resolvedCount === portableCount} (${resolvedCount}/${portableCount})`);
      for (const b of broken.slice(0, 5)) console.log(`[smoke]   BROKEN ${b}`);
      console.log(`[smoke] still absolute (machine-specific by design): ${absoluteCount}`);
    }

    console.log('[smoke] done');
  } catch (err) {
    console.error('[smoke] FAILED', err);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
}

/*
 * When does SkynetOS quit? (2026-11-11, docs/11 § Voice only.) Until now the board's `closed` called
 * `app.quit()`, so JARVIS lived exactly as long as the board. Now a window closing quits the app only
 * if nothing else keeps it up: the other window (board or JARVIS), or voice listening in the tray
 * (`shouldQuitOnClose`, packages/shared/voice-only.ts, test/voice-only.test.ts). The tray's Quit is
 * still `app.quit()`, and the hologram's shutdown switches voice off before its window closes, so
 * with no board open it ends here too.
 */
let appQuitting = false;
app.on('before-quit', () => { appQuitting = true; });

/*
 * Gesture control of the desktop (docs/13 § Safety, S1): the quit WAITS for the injector. While a
 * daemon or an injector exists the first quit is held, a `release` is written, the injector's
 * dispose is awaited (its stdin closes, the helper lets go of anything it holds and leaves) and the
 * daemon is stopped; then the quit is asked for again and goes through. With gesture control off
 * this does nothing at all. The wait is bounded: a helper that will not leave is killed by its
 * owner after 3 s, and nothing here holds the quit past 5. If main dies instead of quitting, the
 * helper's stdin closes all the same and it releases by itself. (`createQuitHold`,
 * services/quit-hold.ts.)
 *
 * With the console (docs/12; merged 2026-11-30) there are two ways in, and both end here: the
 * tray's Quit, and the console window closing (its `closed` calls `app.quit()`, below). Either way
 * the first `before-quit` sets `appQuitting` just above and is then cancelled by this hold, so for
 * up to five seconds the app is alive with `appQuitting` true. In those seconds a board that is
 * closed really closes instead of hiding (`wireBoard`), which is harmless: the quit that set the
 * flag always follows, at the shutdown's end or at the five-second backstop. When it is asked for
 * again nothing cancels it, and the board hidden behind the console closes for real because the
 * flag is set. test/quit-hold.test.ts runs both orders with a button held.
 */
const gestureQuit = createQuitHold({
  active: () => gestureOsActive(),
  shutdown: () => shutdownGestureOs(),
  quit: () => app.quit(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
  log: (line) => console.warn(`[gesture-os] ${line}`)
});
app.on('before-quit', (event) => gestureQuit.beforeQuit(event));

function closeState(closing: AppWindow | null): CloseState {
  // Voice that cannot be read counts as off: the safe answer is to quit, never to run on unseen.
  let voiceOn = false;
  try {
    const voice = voiceStatus();
    voiceOn = voice.enabled && voice.phase !== 'off' && voice.phase !== 'unavailable';
  } catch (err) {
    console.warn('[app] could not read the voice state:', (err as Error).message);
  }
  return { closing, boardOpen: boardWindow() !== undefined, hologramOpen: hologramWindow() !== undefined, voiceOn, trayUp: trayUp() };
}

/** Quit if that was the last thing keeping SkynetOS up. True when it is quitting. */
function quitIfNothingLeft(closing: AppWindow | null): boolean {
  if (appQuitting) return true;
  const what = closing === 'board' ? 'the board' : closing === 'hologram' ? 'the JARVIS window' : 'the last window';
  const state = closeState(closing);
  if (!shouldQuitOnClose(state)) {
    console.log(`[app] ${what} closed; SkynetOS stays up: ${stayReason(state)}`);
    return false;
  }
  console.log(`[app] ${what} closed and nothing else keeps SkynetOS up — quitting`);
  app.quit();
  return true;
}

app.whenReady().then(async () => {
  // A copy that could not take over from a running one starts nothing, and goes.
  if (!(await instanceClaim)) { app.exit(0); return; }
  // Boot timing (services/boot-timing.ts): printed as `[boot]` lines and written to
  // userData/boot-timing.json a moment after the first board load. Bookkeeping only.
  bootStart();
  setBootWriter((timing) => {
    const dir = app.getPath('userData');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'boot-timing.json'), JSON.stringify(timing, null, 2) + '\n', 'utf8');
  });
  const settings = getSettings();
  bootMark('settings');
  console.log(`[settings] devRoots=${settings.devRoots.join(', ')} reducedMotion=${settings.reducedMotion} streamMode=${settings.streamMode}`);

  /*
   * Deferred until after the first paint (2026-09-26 audit). Everything queued here used to run
   * inline before or beside the window's load: the snapshot prune walks board/.snapshots, the
   * speech server spawns Python, the activity feed scans ~/.claude/projects, the faces and the
   * hologram open more windows, the updater and presence start timers. None of it is needed to
   * draw the board, and all of it competed with the renderer for the same first second. Order
   * inside the batch is the order it always ran in; the batch runs after `did-finish-load` plus one
   * idle turn, or after 4 s if the page never reports loading, whichever comes first.
   */
  const deferred: { name: string; run: () => void }[] = [];
  let deferredRan = false;
  const runDeferred = (): void => {
    if (deferredRan) return;
    deferredRan = true;
    bootMark('deferred-start');
    for (const { name, run } of deferred) {
      try { run(); } catch (err) { console.error(`[boot] deferred ${name} failed:`, (err as Error).message); }
      bootMark(`deferred:${name}`);
    }
  };
  deferred.push({ name: 'prune-snapshots', run: () => { void pruneSnapshotsAsync(settings.snapshotRetentionDays); } });

  /*
   * Reap before restore. A crash, a reboot or a Task Manager kill all leave rows claiming to be
   * live, and a session dock that lies about what is running is worse than no dock at all.
   * reapDeadSessions closes the rows whose processes are gone; restoreSessions re-adopts the
   * ones that genuinely survived, so closing and reopening SkynetOS does not orphan an agent.
   */
  reapDeadSessions();
  restoreSessions();
  bootMark('sessions');

  /*
   * The Workbench's hook endpoint (services/claude-hooks.ts; docs/07 § The console), listening BEFORE
   * anything can launch a session: no channel is registered yet, no window exists, and the control
   * pipe is not open. Every embedded launch from here on carries its hooks in the launch's own
   * `--settings` file (services/agent-pty.ts `withWorkbenchHooks`). 127.0.0.1, a port the OS picks, a
   * token made now; its one reply is a constant with no decision in it. If it cannot listen, sessions
   * launch exactly as before and the agents report says they are read from their transcripts.
   */
  // Before any session can start: the hook settings of launches whose SkynetOS has gone are removed. Each holds a token.
  purgeLaunchSettings();
  const workbenchHooks = initClaudeHooks({
    now: () => Date.now(),
    random: (n) => randomBytes(n),
    trustedRoots: () => trustedRoots(),
    log: (line) => console.log(`[claude-hooks] ${line}`)
  });
  try {
    await workbenchHooks.start();
  } catch (err) {
    console.warn(`[claude-hooks] not listening (${(err as Error).message}): agents are read from their transcripts, seconds late`);
  }
  bootMark('claude-hooks');
  /*
   * What is this program's own on disk (services/own-writes.ts): its stores, whole. A change seen
   * there is never called William's edit on the Workbench's map, nor is any file main says it wrote.
   */
  setOwnStores([
    app.getPath('userData'),
    ...(process.env['LOCALAPPDATA'] ? [join(process.env['LOCALAPPDATA'], 'SkynetOS')] : []),
    join(boardRoot(), '.snapshots')
  ]);
  initWorkbenchStations({ dir: () => app.getPath('userData'), log: (line) => console.warn(`[workbench-stations] ${line}`) });
  /*
   * IS THIS A PLACE (services/path-admit.ts; docs/07 § The Workbench): the one test a path passes
   * before it is shown as somewhere an agent is or was. Under a trusted root, not a secret, and on
   * the disk or already on the map. Made before anything can read a transcript; the map itself
   * refuses every agent's path until it has this gate (`setAtlasGate`).
   */
  initPathAdmit({ trustedRoots: () => trustedRoots(), onMap: (path) => onMap(path) });
  setAtlasGate(admitPath);

  registerIpc();
  bootMark('ipc');

  // A question opens over the window he is using: the console first, then the board
  // (`questionOwner`, packages/shared/confirm.ts). Every caller still names the board.
  setQuestionDesk(() => [consoleWindow(), boardWindow()]);

  /*
   * Every OS permission refused, everywhere, before a single window opens. Until 2026-09-11 main
   * set no permission handlers at all, so Electron's defaults decided whether a page could have the
   * camera or the microphone. The vision partition grants itself `media` and nothing else does
   * (services/permissions.ts).
   */
  denyAllPermissions(session.defaultSession, 'default session');
  installVisionProtocol();

  /*
   * Remote devices (docs/08): the same handlers, reached over the remote bridge through
   * `callAsRemote`. Listening only if William turned it on, and never during a smoke capture, which
   * starts its own throwaway server if it wants one.
   */
  setRemoteDispatch(callAsRemote);
  // A call from a browser ON THIS PC is refused what a pinch must not do while hands can press (docs/07 § Remote devices).
  setRemoteHandsProbe(() => pinchCanPress(gestureVoiceApi.status()));
  // The link (docs/15-LINK.md): the host half exists before the server does, so the server is given it. Nothing dials yet.
  prepareLink();
  if (!process.env['SKYNET_SMOKE_DIR']) void startRemoteIfEnabled();

  /*
   * The control channel: how JARVIS Prime reaches this board.
   *
   * `tools/skynet-mcp.mjs` is spawned by Claude Code as a stdio MCP server, so it cannot BE this
   * process — main is already running and owns the board, the database, the command bus and the
   * undo stack. It connects here instead, and every call it makes is dispatched through
   * `callAsAgent`, which is the same handler table the renderer uses narrowed to the authority
   * docs/07-SECURITY.md grants an agent.
   */
  const control = startControlServer(callAsAgent);
  if (!control) console.warn('[control] not listening — JARVIS Prime will report the board as unreachable');

  // The --mcp-config file a session is launched with. Written every run because it names an
  // absolute path that differs between this repo and an installed build.
  const mcpConfig = writeMcpConfig();
  if (mcpConfig) console.log(`[mcp] skynet tools configured at ${mcpConfig}`);
  bootMark('control+mcp');

  /*
   * The console is what opens (docs/12, 2026-11-28); the board is created hidden behind it and
   * shown on request (the console's BOARD button, the tray). A smoke capture photographs the
   * board, so it keeps the old arrangement: the board alone, shown.
   *
   * Merged with Voice only, 2026-11-30 (docs/DECISIONS.md): a `--voice-only` launch opens neither
   * the board nor the console (JARVIS alone, as docs/11 § Voice only says), so it is never console
   * first, and a board asked for later in that run is the board alone under Voice only's rules.
   */
  const consoleFirst = !process.env['SKYNET_SMOKE_DIR'] && !voiceOnlyLaunch && getSettings().console.primary;
  /*
   * The board window, now and whenever the tray asks for one again (2026-11-11, Voice only: it can
   * be closed while JARVIS runs, and "Open board" builds a new one). Every push below goes through
   * `toBoard`, which finds the board window that exists NOW, never the first one by reference.
   */
  const toBoard = (channel: EventName, payload: unknown): void => {
    const board = boardWindow();
    if (board) board.webContents.send(channel, payload);
  };
  /** Manual control drives the board: no board, no cameras. True while they wait for a board. */
  let visionWaiting = false;
  const wireBoard = (board: BrowserWindow): void => {
    if (!process.env['SKYNET_SMOKE_DIR']) attachMinimizeToTray(board);
    // Behind the console (docs/12), closing the board only puts it away: it is still the one place
    // a spoken sentence becomes an action. It closes for real when SkynetOS quits (`appQuitting`).
    if (consoleFirst) {
      board.on('close', (event) => {
        if (appQuitting) return;
        event.preventDefault();
        board.hide();
      });
    }
    /*
     * Closing the board used to be `app.quit()` outright (and before that, a hologram minimised by
     * its own close kept `window-all-closed` from firing, so SkynetOS ran on with no board). Now it
     * quits only if nothing else keeps SkynetOS up (`quitIfNothingLeft` above). Staying up, the
     * cameras close until a board opens again.
     */
    board.on('closed', () => {
      if (quitIfNothingLeft('board')) return;
      stopVision();
      visionWaiting = true;
      // The conversation's BOARD block described what was on screen; nothing is now.
      clearBoardContext();
    });
  };
  // `show` false is the board built hidden behind the console at launch (docs/12); every later ask shows it.
  const openBoard = (show = true): BrowserWindow => {
    const existing = boardWindow();
    if (existing) {
      if (!existing.isVisible()) existing.show();
      if (existing.isMinimized()) existing.restore();
      existing.focus();
      return existing;
    }
    const created = createWindow(show);
    wireBoard(created);
    if (visionWaiting) { visionWaiting = false; restoreVision(); }
    return created;
  };
  /** The tray's "JARVIS Voice only": JARVIS forward FIRST, so closing the board leaves a window up. */
  const enterVoiceOnly = (): void => {
    showHologram(true);
    boardWindow()?.close();
  };
  // Whether a closed JARVIS window was the last thing keeping SkynetOS up (its CLOSE, its SHUT DOWN).
  onHologramClosed(() => { quitIfNothingLeft('hologram'); });
  // A second copy started `--voice-only` opens JARVIS here and goes (services/instance.ts).
  onVoiceOnlyLaunch(() => { showHologram(true); });

  /*
   * The tray icon (services/tray.ts, M13.5): a second home for the board and the JARVIS window, and
   * since 2026-11-11 the way back to either when both are closed and voice runs on. Not during a
   * smoke capture, which runs beside William's own copy and would put a second icon beside his.
   */
  if (!process.env['SKYNET_SMOKE_DIR']) initTray({ openBoard: () => { openBoard(); }, voiceOnly: enterVoiceOnly });

  const win = voiceOnlyLaunch ? undefined : openBoard(!consoleFirst);
  if (win) bootMark('window-created');
  wireConsoleEvents();
  // Slice 2: group replies and queued agent messages ride on turn ends; posts go to every console.
  wireConsoleExtras();
  onGroupPost((post) => toConsole('console:group', post));
  onRequests((list) => toConsole('console:requests', list));
  probeElevation();
  if (consoleFirst) {
    const front = createConsoleWindow();
    // The console is the program now: closing it quits. Closing the board only puts it away (`wireBoard`).
    front.on('closed', () => app.quit());
    // The agents that were open in the console when SkynetOS last closed come back, each resuming its
    // own conversation in its tab (2026-12-05). Not in a smoke run: that one starts its own probes.
    if (!process.env['SKYNET_SMOKE_DIR'] && !consoleSmokeRequested()) {
      front.once('ready-to-show', () => {
        setTimeout(() => {
          void reopenAfterRestart(openAtCloseFile())
            .then((lines) => { for (const line of lines) console.log(`[sessions] ${line}`); })
            .catch((err: unknown) => console.warn('[sessions] reopening the console\'s agents failed:', (err as Error).message));
        }, 3000);
      });
    }
  }
  if (win) {
    win.once('ready-to-show', () => bootMark('ready-to-show'));
    win.webContents.once('did-start-loading', () => bootMark('did-start-loading'));
    win.webContents.once('dom-ready', () => bootMark('dom-ready'));
    win.webContents.once('did-fail-load', (_e, code, desc) => console.warn(`[boot] renderer failed to load: ${code} ${desc}`));
    win.webContents.once('did-finish-load', () => { bootMark('did-finish-load'); setImmediate(runDeferred); });
  } else {
    // Voice only: JARVIS is the first window, whatever `hologram.enabled` says (nothing is written),
    // and the deferred batch waits for it to load the way it waits for the board.
    console.log('[app] voice only: JARVIS Voice without the board (docs/11 § Voice only)');
    initHologramWindow();
    showHologram(false);
    hologramWindow()?.webContents.once('did-finish-load', () => setImmediate(runDeferred));
  }
  // A page served by the vite dev server takes about 6 s to load; the fallback must not beat it.
  setTimeout(runDeferred, 8000).unref?.();

  // Push live session and service state to the renderer. The dock must not have to poll.
  // Every push also goes to connected remote devices (a no-op while remote is off).
  onSessionsChanged((sessions) => {
    toBoard('sessions:changed', sessions);
    // The console's tabs are these sessions (docs/12).
    consoleWindow()?.webContents.send('sessions:changed', sessions);
    remoteBroadcast('sessions:changed', sessions);
  });
  onServicesChanged((services) => {
    toBoard('services:changed', services);
    remoteBroadcast('services:changed', services);
  });
  onFileChanged((event) => {
    toBoard('files:changed', event);
    consoleWindow()?.webContents.send('files:changed', event);
    remoteBroadcast('files:changed', event);
  });

  // The avatar's frames folder changed: the board redraws any logo that shows the avatar's face.
  void import('./services/avatar-frames.js').then(({ onAvatarChanged }) => {
    onAvatarChanged((name) => { toBoard('avatar:changed', { name }); remoteBroadcast('avatar:changed', { name }); });
  });

  /*
   * Away (sleep) mode: presence is checked every 30 s, and the away run's status and transcript
   * are pushed as they happen. Not during a smoke run, whose idle machine would otherwise send the
   * capture to sleep. See services/presence.ts.
   */
  /*
   * Manual control. Gestures arrive from the vision window as events, never as landmarks, and are
   * forwarded to the board to be acted on exactly like a keypress. Not broadcast to remote devices:
   * a hand in front of this desk's cameras is driving THIS screen.
   */
  setVisionHandlers({
    onEvent: (event) => { toBoard('gesture:event', event); },
    onStatus: (status) => { toBoard('gesture:state', status); }
  });
  // Manual control comes back on if it was on when the app closed, as remote does.
  // Not without a board (Voice only): the cameras wait for one, and openBoard restores them then.
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'vision', run: () => { if (boardWindow()) restoreVision(); else visionWaiting = true; } });
  /*
   * Voice, speech and desktop events go to the board AND to the JARVIS Voice window
   * (services/hologram-window.ts), which is a view over the same three streams (docs/11). The
   * board still does the acting; the hologram only shows it.
   */
  const toBoardAndHologram = (channel: EventName, payload: unknown): void => {
    toBoard(channel, payload);
    const holo = hologramWindow();
    if (holo) holo.webContents.send(channel, payload);
  };
  setVoiceHandlers({
    onStatus: (status) => toBoardAndHologram('voice:state', status),
    onWake: (wake) => toBoardAndHologram('voice:wake', wake),
    onHeard: (heard) => toBoardAndHologram('voice:heard', heard),
    // Levels go to the hologram alone: the board has nothing to move to them (F1, 2026-09-26).
    onLevels: (levels) => { sendToHologram('voice:levels', levels); }
  });
  setSpeechHandlers({
    onState: (state) => toBoardAndHologram('speech:state', state),
    onLevels: (levels) => { sendToHologram('speech:levels', levels); }
  });
  // The synthesis server takes minutes to load its model; start it early, but after the board is up.
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'speech', run: () => startSpeechAtBoot() });
  // The globe's scene: what Claude is touching on this machine, from the transcripts it writes.
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'activity-feed', run: () => startActivityFeed() });
  setDesktopHandlers({ onState: (state) => toBoardAndHologram('desktop:state', state) });
  /*
   * Gesture control of the desktop (docs/13; services/gesture-os.ts). Its status goes to the board
   * and the JARVIS window and nowhere else: never to a remote device. A change to the displays lets
   * go and pauses. If the switch was on when the app closed, the daemon and the injector come back
   * after the first paint, and it ends PAUSED whatever the file says (S2). Never in a smoke capture.
   */
  setGestureOsHandlers({
    onState: (status) => toBoardAndHologram('gestureOs:state', status),
    /*
     * The indicator's only home is the JARVIS window, and hands never move the mouse with it off
     * screen. Opened without writing `hologram.enabled` and without taking focus (as `--voice-only`
     * opens it); restored if it was minimised. True when it exists and is not minimised.
     */
    showIndicator: () => {
      showHologram(false);
      const holo = hologramWindow();
      if (!holo) return false;
      if (holo.isMinimized()) holo.restore();
      return !holo.isMinimized();
    },
    /*
     * S6: every visible SkynetOS window that is neither the board nor the JARVIS window. Those are
     * the ones that can show an agent's prompt or an embedded claude.ai page (the console window,
     * where every embedded agent's terminal and its permission prompts are; a chat window; a face
     * window); a gesture presses nothing on them. Named by exclusion, so a window added later is
     * covered until someone decides otherwise (`agentSurfaceBounds`, services/gesture-os.ts, and
     * its test, which names the console).
     */
    agentSurfaces: () => agentSurfaceBounds(BrowserWindow.getAllWindows(), boardWindow(), hologramWindow()),
    // A plan, a taught action's replay or dictation, running or within the last two seconds.
    automationRecent: (withinMs) => desktopAutomationRecent(withinMs) || dictationRecent(withinMs),
    /*
     * ARM opens the Workbench (William, 2026-12-05: "I think ARM should open the workbench"): the same
     * push as "go inside", which opens the window and waits for it to load. If the globe has not gone
     * in within WORKBENCH_OPEN_MS, ARM arms the desktop as before (services/gesture-os.ts).
     */
    openWorkbench: () => {
      void sendHologramControl({ op: 'workbench', on: true }).catch((err: Error) => console.warn('[gesture-os] the Workbench could not be asked for:', err.message));
      return true;
    }
  });
  // Closed for real, or minimised (the OS close is a minimise here): armed, that pauses, released first.
  onHologramClosed(() => gestureOsIndicatorHidden());
  onHologramMinimized(() => gestureOsIndicatorHidden());
  watchGestureOsDisplays();
  /*
   * The wrist inside the Workbench (services/workbench-ticks.ts). It can do one thing: hand the
   * gesture daemon its own `haptic` request, and only while the Workbench has the hands (asked of the
   * feed below at the moment of sending), a watch is streaming and the rates hold. Its clock is the
   * frames' own: the newest frame's stamp, carried forward, so a wall clock that is stepped cannot
   * make a fresh frame look old.
   */
  const frameClock = { at: 0, perf: 0 };
  const workbenchTicks = initWorkbenchTicks({
    haptic: (pattern, strength) => gestureOsHaptic(pattern, strength),
    route: () => workbenchFeed.route(),
    strength: () => gestureOsConfig(getSettings().gesture).watch.hapticStrength,
    // The microphone is open, or JARVIS is speaking: a feel is dropped and the one message waits.
    quiet: () => turnState().mic !== 'closed' || speechQuietMs() === 0,
    now: () => (frameClock.perf === 0 ? Date.now() : frameClock.at + (performance.now() - frameClock.perf)),
    log: (line) => console.warn(`[workbench-ticks] ${line}`)
  });
  /*
   * Live hands for the Workbench (docs/14 § Presence; services/workbench-hands.ts). While the JARVIS
   * window's globe is INSIDE (the window laid out as the Workbench, or its page's word that it went
   * inside in the window as it is: `hologramWorkbenchHasHands`), each camera frame the gesture service
   * receives is also sent to THAT window as `workbench:hands`: to its webContents and nowhere else
   * (never the board, never a remote device), and nothing can ask for it. The route follows that one
   * answer (`hologram:setWorkbench` in ipc.ts; here the window closing, and every other change to it:
   * the page reloading, a display that went): inside, the desktop machine is let go of and kept paused.
   */
  const workbenchFeed = initWorkbenchHands({
    send: (sample) => {
      const holo = hologramWindow();
      if (!holo || holo.webContents.isLoading()) return false;
      holo.webContents.send('workbench:hands' satisfies EventName, sample);
      return true;
    },
    setRoute: (route) => setGestureOsRoute(route),
    windowHasWorkbench: () => hologramWorkbenchHasHands(),
    log: (line) => console.warn(`[workbench-hands] ${line}`)
  });
  // Each frame goes to the feed, and to the wrist (which reads only what the frame says of the watch).
  setGestureOsFrameTap((frame, atMs) => {
    frameClock.at = atMs;
    frameClock.perf = performance.now();
    workbenchFeed.frame(frame, atMs);
    workbenchTicks.frame(frame, atMs);
  });
  onHologramClosed(() => workbenchFeed.follow(false));
  onHologramWorkbenchHands((has) => workbenchFeed.follow(has));
  /*
   * The Workbench's map (docs/14 § The world; services/workbench-world.ts). While the JARVIS window
   * is laid out as the Workbench it is sent the store's whole map: on entering, when a slot changes
   * hands, and when a look at the disk changed an answer. To THAT window's webContents and nowhere
   * else (never the board, never a remote device), and nothing can ask for it.
   */
  const workbenchMap = initWorkbenchWorld({
    send: (snapshot) => {
      const holo = hologramWindow();
      if (!holo || holo.webContents.isLoading()) return false;
      holo.webContents.send('workbench:world' satisfies EventName, snapshot);
      return true;
    },
    snapshot: () => worldSnapshot(),
    rev: () => worldRev(),
    refreshFlags: () => refreshWorldFlags(),
    // ONE LAND (2026-12-05, docs/14 § Islands and inks): the map is the globe's land outside too, so it is
    // followed while the JARVIS window is open, inside or not.
    windowHasWorkbench: () => hologramWindow() !== undefined,
    setTicker: (fn, ms) => setInterval(fn, ms),
    clearTicker: (handle) => clearInterval(handle as NodeJS.Timeout),
    log: (line) => console.warn(`[workbench-world] ${line}`)
  });
  onHologramClosed(() => workbenchMap.follow(false));
  // A JARVIS window already open when this runs: its land from now (a page loading later asks in hologram-window.ts).
  if (hologramWindow()) workbenchMap.follow(true);
  /*
   * Which agent is where, and which one is WAITING (services/workbench-agents.ts). Built only while
   * the globe is inside, and sent to THAT window's webContents and nowhere else (never the board,
   * never the console, never a remote device); nothing can ask for it. It shows a wait and never
   * answers one. The wrist is shown each report first: a wait that has just begun may tick.
   */
  const workbenchAgents = initWorkbenchAgents({
    now: () => Date.now(),
    launched: () => listSessions(),
    feed: () => feedSessions(),
    roster: () => consoleRoster(),
    trustedRoots: () => trustedRoots(),
    // Where an orb sits is a place, or nothing: the same test the map and the globe's centre ask.
    admit: (path) => admitPath(path),
    hooksListening: () => workbenchHooks.where() !== null,
    forget: (session) => workbenchHooks.forget(session),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
    log: (line) => console.warn(`[workbench-agents] ${line}`)
  }, (report) => {
    workbenchTicks.agents(report);
    const holo = hologramWindow();
    if (!holo || holo.webContents.isLoading()) return;
    holo.webContents.send('workbench:agents' satisfies EventName, report);
  });
  workbenchHooks.onEvent((fact) => {
    // True when the agents service took the hook; one it DROPPED says nothing further (review 4).
    const taken = workbenchAgents.hook(fact);
    // A hook is a sign of an agent at work: nothing on disk is called his around it (services/workbench-sources.ts).
    noteAgentHeard(fact.at);
    // Which conversation ended is said only for a hook that was taken: a dropped one must not end another's background work.
    if (taken && fact.event === 'SessionEnd' && fact.claude) noteAgentSessionEnded(fact.claude);
  });
  onSessionsChanged(() => {
    workbenchAgents.poke();
    // A session whose process has gone took whatever it had sent to the background with it.
    for (const row of listSessions()) if ((row.state === 'exited' || row.state === 'error') && row.claudeSessionId) noteAgentSessionEnded(row.claudeSessionId);
  });
  /*
   * "Since you left" (services/workbench-since.ts): what changed while he was not inside, built from
   * sessions' transcripts and the disk each time the globe goes inside, and sent to THAT window alone.
   * The system's temporary folders are scratch: what agents write there is counted, not listed.
   */
  const sinceHint = (id: string): SinceHint | undefined => {
    const rows = listSessions().filter((row) => row.id === id || row.claudeSessionId === id);
    const row = rows.find((r) => r.state === 'running' || r.state === 'starting') ?? rows[0];
    if (!row) return undefined;
    const hint: SinceHint = { node: row.nodeId };
    // A session re-adopted after a restart is listed under its node's id in place of a name: that is not a name.
    if (row.nodeName && row.nodeName !== row.nodeId) hint.label = row.nodeName;
    if (row.state === 'error') hint.state = 'failed';
    else if (row.state === 'exited') hint.state = typeof row.exitCode === 'number' && row.exitCode !== 0 ? 'failed' : 'finished';
    else if (row.mode === 'embedded') {
      // Only what a hook can know better than a transcript: it is waiting, a turn is running, its turn ended.
      const orb = workbenchAgents.orbState(row.id);
      if (orb === 'waiting') hint.state = 'waiting';
      else if (orb === 'working') hint.state = 'running';
      else if (orb === 'idle') hint.state = 'finished';
    }
    return hint;
  };
  const workbenchChanges = initWorkbenchSince({
    now: () => Date.now(),
    userData: app.getPath('userData'),
    known: () => worldSnapshot().entries,
    trustedRoots: () => trustedRoots(),
    session: sinceHint,
    scratchRoots: () => [...new Set([tmpdir(), app.getPath('temp')])],
    // This program's own writes are never called his, and it says from when it knows what it wrote.
    own: { wrote: (path, at) => isOwnWrite(path, at), touched: (path, from, to) => ownWriteWithin(path, from, to), knownFrom: () => ownWritesKnownFrom() },
    // What main itself witnessed of agents this run, by hook and by the live feed.
    witnessed: () => witnessedAgentActivity(),
    send: (report) => {
      const holo = hologramWindow();
      if (!holo || holo.webContents.isLoading()) return false;
      holo.webContents.send('workbench:since' satisfies EventName, report);
      return true;
    },
    log: (line) => console.warn(`[workbench-since] ${line}`)
  });
  // The globe came out without a request saying so (the window closed, the page went, a display went):
  // his leaving is recorded and the agents report stops. Going IN is always a request (ipc.ts).
  const globeOut = (): void => { void workbenchChanges.follow(false); workbenchAgentsFollow(false); };
  onHologramClosed(globeOut);
  onHologramWorkbenchHands((has) => { if (!has) globeOut(); });
  /*
   * Deeds (services/workbench-deeds.ts; the door is services/workbench-door.ts): what a selection
   * inside the globe may ask main to DO. Each dependency below is something SkynetOS already does;
   * none stops, kills, deletes, discards, approves or writes raw keys. The door refuses everything
   * while the globe is outside, and lets a brief through only for words the voice pipeline heard.
   */
  const workbenchDeeds = createWorkbenchDeeds({
    trustedRoots: () => trustedRoots(),
    look: (path) => {
      try {
        const real = realpathSync.native(path);
        return { real, dir: statSync(real).isDirectory() };
      } catch {
        return null;
      }
    },
    sessions: () => listSessions(),
    phase: (sessionId) => agentStatus(sessionId)?.phase ?? null,
    orbState: (sessionId) => workbenchAgents.orbState(sessionId),
    nodes: (nodeId) => {
      const found = [];
      for (const boardId of listBoards()) {
        const load = loadBoard(boardId);
        const node = load.ok ? findNode(load.board, nodeId) : undefined;
        if (node) found.push({ boardId, node });
      }
      return found;
    },
    // As "switch to the ... agent" does: the console forward, on that agent's tab. It types nothing.
    showTab: (boardId, nodeId) => {
      const front = consoleWindow();
      if (!front) return false;
      showConsole();
      front.webContents.send('console:focus' satisfies EventName, { boardId, nodeId });
      return true;
    },
    openInEditor: (path) => openWithEditor('notepadpp', path),
    reveal: (path, dir) => {
      const windowsPath = path.replace(/\//g, '\\');
      if (dir) void shell.openPath(windowsPath);
      else shell.showItemInFolder(windowsPath);
    },
    // Nothing centres the board on a node from main yet: it is shown, and that is said.
    showNode: () => {
      showBoard();
      return { shown: boardWindow() !== undefined, centred: false };
    },
    startService: (boardId, node) => {
      const already = serviceFor(boardId, node.id)?.state === 'running';
      const started = startService(boardId, node);
      return started.ok ? { ok: true, ...(already ? { already: true } : {}) } : { ok: false, ...(started.error ? { error: started.error } : {}) };
    },
    // `sendToAgent`: one line and Enter, FROM OUTSIDE the terminal. It asks the whole rule itself, with the
    // session's own screen (at rest by every witness, the prompt box seen empty), and REFUSES otherwise: the
    // check the deeds make first, on hooks alone, permits nothing (review 4). Never `sendOwnLine`, never raw keys.
    typeLine: (sessionId, text) => sendToAgent(sessionId, text)
  });
  initDeedDoor({
    inside: () => hologramWorkbenchHasHands(),
    perform: (deed, by) => workbenchDeeds.perform(deed, by),
    // A brief is what main itself reads out of what it heard: the agent he NAMED is resolved against main's own
    // running sessions, and the session is main's own row (a row, "more than one", or none: each refused as itself).
    running: () => workbenchAgents.running(),
    sessionRow: (id) => workbenchAgents.rowOf(id),
    log: (line) => console.warn(`[workbench-deeds] ${line}`)
  });
  if (!process.env['SKYNET_SMOKE_DIR']) {
    deferred.push({ name: 'gesture-os', run: () => { void restoreGestureOs().catch((err: unknown) => console.warn('[gesture-os] could not start:', (err as Error).message)); } });
    /*
     * Whose map (services/workbench-sources.ts): his own edits seen on disk, and the board's nodes.
     * After the first paint and never in a smoke capture. The agent feed hands it every access
     * (services/activity-feed.ts `consume`), and main's own writes are never called his
     * (services/own-writes.ts). If it cannot start, the map holds agents' touches only, as before.
     */
    deferred.push({ name: 'workbench-sources', run: () => { void startWorkbenchSources(); } });
    /*
     * ONCE PER MAP (services/globe-atlas-store.ts `confirmAtlasOnce`): what an older run put on the map
     * before the map asked whether a path was a place is asked about now, and what is not one is let
     * go. The map as it was is kept beside it. After the first paint; never in a smoke capture.
     */
    deferred.push({
      name: 'atlas-gate',
      run: () => {
        const roots = (): string[] => trustedRoots();
        void confirmAtlasOnce({
          trusted: (path) => roots().some((root) => path === root || path.startsWith(`${root}/`)),
          exists: async (path) => {
            // A share can take seconds to say no: it is not asked, and what is not asked is kept.
            if (path.startsWith('//')) return undefined;
            try { await fsp.stat(/^[a-z]:$/i.test(path) ? `${path}/` : path); return true; } catch (err) {
              const code = (err as NodeJS.ErrnoException).code;
              return code === 'ENOENT' || code === 'ENOTDIR' ? false : code === 'EACCES' || code === 'EPERM' ? true : undefined;
            }
          }
        }).catch((err: unknown) => console.warn('[globe-atlas] the map could not be confirmed:', (err as Error).message));
      }
    });
  }
  /*
   * One turn at a time (services/turn.ts, docs/11): the turn's state goes to both windows; a
   * sentence that starts a turn goes to the board to be acted on (and to the hologram to be shown)
   * as `voice:heard`, carrying its turn id. What the engine may do itself: say a line ("One moment.",
   * "Done.", a time-out), wait for silence, halt the desktop, stop speaking. Never open a microphone.
   */
  setTurnHandlers({
    onState: (state) => toBoardAndHologram('turn:state', state),
    // With no board window to act on it (Voice only), main acts on it: services/voice-only.ts.
    onSentence: (heard, origin) => {
      // Where the globe is as this sentence starts its turn: only inside is a sentence read as the Workbench's (intent.ts).
      const inside = hologramWorkbenchHasHands();
      const sentence = { ...heard, workbench: { inside } };
      // MAIN'S OWN RECORD of the sentence it is handing out: the only thing a Workbench `said` is ever made from
      // (services/workbench-door.ts). Where main got it stays in main; no window is asked to say it back.
      noteSentenceOut({ text: heard.text, origin, inside, ...(heard.turnId !== undefined ? { turnId: heard.turnId } : {}) });
      toBoardAndHologram('voice:heard', sentence);
      if (!boardWindow()) void actWithoutBoard(sentence);
    }
  });
  // Where each turn's time went, one JSON line per turn (services/turn-timing.ts; docs/11).
  setTurnTimingFile(join(app.getPath('userData'), 'turn-timing.jsonl'));
  setTurnEffects({
    say: (text) => say({ text, interrupt: false }),
    whenSpeechIdle: (timeoutMs) => whenSpeechIdle(timeoutMs),
    halt: () => {
      haltPlan();
      // Every stop the turn engine makes (`turn:stop` from Esc or STOP, "Jarvis, stop" said while a
      // turn is busy, its own watchdog) also pauses gesture control of the desktop when it is armed,
      // with or without a board open (docs/13 § Voice). Handed the three-request API: no switch, no re-arm.
      void pauseIfArmed(gestureTurnStopApi).then((also) => { if (also === 'failed') console.warn('[gesture-os] a stop could not pause the gestures'); });
    },
    stopSpeaking: () => { stopSpeaking(); }
  });
  // The scene (what Claude Code is touching) reaches the JARVIS window as `hologram:scene` (F1).
  attachHologramScene(onScene);
  // What those files say about each other (imports, links), read in main, bounded, for the globe's islands (docs/14).
  startGlobeRelations(onScene, (payload) => { sendToHologram('hologram:relations', payload); });
  // Voice, like manual control, comes back on only if it was on when the app closed.
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'voice', run: () => restoreVoice() });

  onAwayState((status) => { toBoard('away:state', status); remoteBroadcast('away:state', status); });
  onAwayLog((event) => { toBoard('away:log', event); remoteBroadcast('away:log', event); });
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'presence', run: () => startPresence() });

  // A detached popout terminal can be closed in ways that never reach our 'exit' handler, so the
  // dock is reconciled against the OS on a slow timer as well as on events.
  const sweep = setInterval(() => { sweepSessions(); sweepServices(); }, 5000);

  /*
   * task.scheduled nodes run while the app is open (services/scheduler.ts). Not during a smoke
   * capture: a screenshot run at 8 am must not start the morning's Prime session.
   */
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'scheduler', run: () => startScheduler() });

  /*
   * The link (docs/15-LINK.md): this machine and the other one as one SkynetOS. A satellite dials the
   * PC here; a primary starts hearing its laptop. Not during a smoke capture, which runs beside
   * William's own copy and must not appear to the PC as a second laptop.
   */
  if (!process.env['SKYNET_SMOKE_DIR']) {
    deferred.push({
      name: 'link',
      run: () => {
        setLocalConsoleOpener(() => { if (consoleWindow()) showConsole(); else showBoard(); });
        startLink({ sessions: () => liveSessions().length, runTask: runTaskForPeer });
        /*
         * A SATELLITE OPENS ON THE PC. Paired: the PC's console, in its own contained window, in
         * front of this laptop's console (which stays the program: closing IT quits). Not paired
         * yet: this machine's LINK panel, where the code from the PC is typed.
         */
        if (linkRole() === 'satellite' && !consoleSmokeRequested()) {
          if (linkToken()) { const pc = createSatelliteWindow(); pc.once('ready-to-show', () => pc.focus()); }
          else createLinkWindow();
        }
      }
    });
  }

  /*
   * The calendar feed (services/schedule-feed.ts): keeps schedule/calendar.json current for every
   * panel.calendar face. Runs during a smoke capture too, so the pane is drawn from the real file;
   * it fetches no iCal feed then.
   */
  deferred.push({ name: 'schedule feed', run: () => startScheduleFeed() });

  /*
   * The vault matrix's counter (services/vault-graph.ts): which notes Obsidian opened, from
   * workspace.json, in every vault a console agent works in. Read-only on the vault; the counts go
   * to userData/vault-access.json.
   */
  deferred.push({ name: 'vault access', run: () => { startVaultAccess(() => consoleRoster().map((agent) => agent.cwd)); } });

  /*
   * Program updates: an installed copy only, and never during a smoke run. Pushed to the board
   * window alone, not to remote devices: a phone can do nothing about an update (docs/07).
   */
  onUpdateStatus(() => { toBoard('update:state', updateStatus()); });
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'updater', run: () => { void startUpdater(); } });

  /*
   * JARVIS face windows (services/avatar-window.ts): beside the web Face and every JARVIS Prime
   * terminal. The frames folder always exists, so there is somewhere to drop them. Not during a
   * smoke capture, which re-adopts William's live sessions and would open their faces over it.
   */
  ensureAvatarFolder();
  if (!process.env['SKYNET_SMOKE_DIR']) deferred.push({ name: 'faces', run: () => initAvatarWindows() });
  // The JARVIS Voice window, when William has switched it on (docs/11). Not during a smoke capture.
  if (!process.env['SKYNET_SMOKE_DIR'] && !voiceOnlyLaunch) deferred.push({ name: 'hologram', run: () => initHologramWindow() });

  /*
   * Head -> Prime. A message the Face flagged with `run:` starts a real session on the Hands node.
   *
   * Polled rather than watched. The mailbox is a directory in the repo that git, an editor, the
   * Face's own clipboard path and the Hands themselves all write to, and a file watcher on a
   * directory with that many writers fires on partial writes — half a message dispatched as a task
   * would be worse than one dispatched ten seconds late. Ten seconds is imperceptible for
   * something whose other end is a human typing into a chat window.
   */
  const dispatch = setInterval(() => {
    // Standing orders first, so a `standing:` message is never also considered for `run:`.
    for (const result of applyStandingOrders()) {
      if (result.ok) console.log(`[mail] standing orders replaced from ${result.file}`);
      else console.warn(`[mail] standing orders NOT applied from ${result.file}: ${result.error}`);
    }
    void dispatchMail().then((results) => {
      for (const result of results) {
        const what = `"${result.subject}" (${result.file})`;
        if (result.ok) console.log(`[mail] autonomous run started on ${result.nodeId}: ${what}`);
        else console.warn(`[mail] did not run ${what}: ${result.error}`);
        toBoard('mail:dispatched', result);
        remoteBroadcast('mail:dispatched', result);
      }
    });
  }, 10_000);
  app.on('will-quit', () => {
    clearInterval(sweep);
    clearInterval(dispatch);
    stopScheduler();
    stopLink();
    stopScheduleFeed();
    stopVaultAccess();
    // The pipe dies with us; the file naming it must not outlive it, or the next proxy waits on
    // a pipe that is not there rather than reporting that SkynetOS is closed.
    stopControlServer();
    void stopRemote();
    // Agent popouts are detached on purpose and outlive us. Services do not: a dev server that
    // survives the app that started it is a port you cannot rebind and a process you cannot find.
    stopAllServices();
    // A conversation window is ours, not the OS's — it must not outlive the board it belongs to.
    closeAllChatWindows();
    // The cameras close with the app, whatever the setting says. A webcam left streaming by a
    // process that has gone is the one failure mode of this feature nobody would forgive.
    stopVision();
    stopVoice();
    // The faces, the helper that watches terminal windows, and the frames-folder watcher go with it.
    closeAllFaces();
    // The JARVIS Voice window is ours too: close is minimise while we run, close for real now.
    closeHologramWindow();
    // Embedded sessions live in terminals this process holds; they close with it (docs/12). Which
    // agents were open is written first, so the next start reopens them (2026-12-05).
    noteOpenAtClose(openAtCloseFile());
    stopAgentPtys();
    // The tray icon, so Windows does not keep a dead one until the pointer passes over it.
    destroyTray();
    // The Workbench's watches on disk, its hook endpoint, and the agents report's timers.
    stopWorkbenchSources();
    workbenchAgents.stop();
    void workbenchHooks.stop();
    // The transcript tail and the pin atlas's pending write.
    stopActivityFeed();
    stopGlobeRelations();
    stopWindowTracker();
    stopAvatarWatchers();
    // The animated-face logos' mood watch (services/avatar-mood.ts) goes with the board.
    stopNodeMoods();
    // An away run is ours: it must not keep working after the board that watches it has closed.
    stopPresence();
    stopUpdater();
    void stopWatching();
    closeDb();
  });

  const smokeDir = process.env['SKYNET_SMOKE_DIR'];
  if (smokeDir && win) {
    // Renderer console output goes to the renderer's own devtools, which a headless capture run
    // never opens. Forwarding the lines we care about is how the smoke log can show that the
    // router actually re-ran after a node moved, rather than asserting that it must have.
    /*
     * Renderer console -> smoke log.
     *
     * Errors are forwarded unconditionally, not just the tagged lines. A React hooks violation
     * introduced while wiring the usage meter rendered a completely blank window, and the capture
     * dutifully saved a screenshot of an empty board with no hint of why — the error existed only
     * in a devtools window a headless run never opens.
     */
    win.webContents.on('console-message', (event) => {
      if (/^\[(router|atlas|ui|mosaic)\]/.test(event.message) || String(event.level) !== 'info') {
        console.log(`[renderer:${String(event.level)}] ${event.message}`);
      }
    });
    if (consoleSmokeRequested()) {
      // The console's own proof (services/console-smoke.ts): a real embedded session, photographed.
      const front = createConsoleWindow();
      front.webContents.on('console-message', (event) => {
        if (String(event.level) !== 'info') console.log(`[console-renderer:${String(event.level)}] ${event.message}`);
      });
      front.once('ready-to-show', () => void runConsoleSmoke(front, smokeDir));
    } else {
      win.once('ready-to-show', () => void runSmokeCapture(win, smokeDir));
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openBoard();
  });

  // Nothing in this app has any business loading remote code into the main window. The board and
  // the JARVIS window share the default session (neither has a partition), so this covers both, and
  // is set whether or not a board is open (Voice only).
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
    const devServer = process.env['ELECTRON_RENDERER_URL'];
    if (isDev && devServer && details.url.startsWith(devServer)) return cb({});
    console.warn(`[security] blocked remote request from the main window: ${details.url}`);
    cb({ cancel: true });
  });
});

app.on('window-all-closed', () => {
  // Every window has gone: quit, unless voice is listening in the tray (`shouldQuitOnClose`).
  if (process.platform !== 'darwin') quitIfNothingLeft(null);
});
