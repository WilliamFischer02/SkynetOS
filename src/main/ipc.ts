import { app, ipcMain, screen, shell } from 'electron';
import { CHANNELS, consoleCallRefusal, isAgentMethod, isConfirmMethod, isGestureOsMethod, isHologramAllowed, isRemoteMethod, isVisionMethod, isVisionShared, isVoiceMethod, isWindowMethod, isWorkbenchMethod, type Channel, type SessionStartResult, type SkynetApi } from '@shared/ipc.js';
import { prepareRemoteCall } from '@shared/remote.js';
import type { BoardNode } from '@shared/types.js';
import { asWilliam, type Actor, type CommandRequest } from '@shared/commands.js';
import { DEFAULT_FOOTPRINT, isDecorPart } from '@shared/types.js';
import { findNode, listBoards, loadBoard, loadBoardByFile } from './services/board-store.js';
import { apply, historyStatus, redo, undo } from './services/command-bus.js';
import { pick } from './services/pickers.js';
import { boardWindow } from './services/main-window.js';
import { consoleRoster, isConsoleSender, runConsoleVoice, showAgentInConsole } from './services/console-window.js';
import { agentBuffer, agentStatuses, markAgentSeen, resizeAgent, sendOwnLine, writeAgent } from './services/agent-pty.js';
import { showBoard } from './services/tray.js';
import { agentFeed } from './services/agent-pty.js';
import { browseFolders, consolePrefs, loadoutView, withMachineFolders } from './services/console-prefs.js';
import {
  agentCandidates, agentRequest, restartAgent, agentRosterForAgents, agentSend, answerRequest, openRequests, setFoldersFor, chooseForAgent, ciFor, consoleEnv, groupFeed, groupReadForAgent,
  isCandidate, postToGroup, receiveUpload, removeGroup, saveGroup, setMainAgent
} from './services/console-extras.js';
import { agentNameFor, isGithubUrl } from '@shared/console.js';
import { basename } from 'node:path';
import { addWeeklyReadings, getSettings, setFableResetsAt, setUsagePlan } from './services/settings.js';
import { lastClaudeSessionId } from './services/db.js';
import { resumeCommandLine } from './services/launch-args.js';
import { mosaicForBoardTile, mosaicForNode } from './services/mosaic.js';
import { clearUsageCache, readUsage, usageRoutes } from './services/usage.js';
import { hardwareSnapshot } from './services/hardware.js';
import { clearModelCache, fableStatus } from './services/model-availability.js';
import { describePromptFiles, pickPromptFiles, sendPrompt } from './services/prompt-send.js';
import { isPlanId } from '@shared/plans.js';
import { archiveMail, listMail, sendMail } from './services/mailbox.js';
import { financeStatus } from './services/finance.js';
import { calendarStatus } from './services/schedule-feed.js';
import {
  listSessions,
  startSession,
  stopSession
} from './services/session-manager.js';
import {
  listServices,
  serviceTail,
  startService,
  stopService
} from './services/service-runner.js';
import { openNodeTerminal, openTarget } from './services/shell-opener.js';
import { resolveArtifact, resolveBoardArtifacts } from './services/artifacts.js';
import { startDragOut } from './services/drag-out.js';
import { dragExplorerItem, listExplorer, openExplorerItem } from './services/explorer.js';
import { classify, suggestionToNode } from './services/ingest.js';
import { watchBoard } from './services/watchers.js';
import { apply as applyCommand } from './services/command-bus.js';
import { findFreeSpaceOnBoard } from './services/placement.js';
import { freeNodeId, makeNode } from './services/node-factory.js';
import {
  edgesFromPhantom,
  findPhantomSpot,
  nodeFromPhantom,
  phantomFromProposal,
  withoutPhantom,
  type PhantomProposal
} from '@shared/phantoms.js';
import { pasteNodes } from './services/paste.js';
import { summonJarvis } from './services/summon.js';
import { createPairCode, remoteStatus, revokeDevice, runTailscaleServe, setRemoteEnabled } from './services/remote.js';
import { isVisionSender, reportVision, setTrainMode, setVisionEnabled, visionEvents, visionStatus } from './services/vision.js';
import {
  addGestureSample,
  deleteGesture,
  dropGestureSample,
  gestureCalibration,
  gestureHealthReport,
  gestureLibrary,
  repairGestureLibrary,
  resetGestureSamples,
  saveCalibration,
  saveGesture,
  gestureAnalysis,
  setGestureFrames,
  setGestureMode,
  setGestureTravel,
  tuneGestureLibrary
} from './services/gesture-store.js';
import { isVoiceSender, setVoiceEnabled, voiceCaptured, voiceLevels, voiceMic, voiceStatus } from './services/voice.js';
import { reportTurn, sentence as turnSentence, stopTurn, turnState } from './services/turn.js';
import { boardContext, setBoardContext } from './services/board-context.js';
import { closeHologram, hologramStatus, hologramWorkbenchHasHands, isHologramSender, minimizeHologram, openHologram, setHologramDesk, setHologramEnabled, setHologramSize, setHologramWorkbench, shutdownHologram } from './services/hologram-window.js';
import { answerConfirm, confirmThemed, isConfirmSender } from './services/confirm-window.js';
// fork G, 2026-09-26: spoken controls for the JARVIS window, saved actions by name, dictation.
import { runNamedAction, sendHologramControl } from './services/hologram-control.js';
import { dictateStatus, initDictate, toggleDictation } from './services/dictate.js';
// 2026-09-27: a dictation target window, and the split beside a terminal.
import { dictateSetTarget } from './services/dictate-target.js';
import { hologramSplit } from './services/window-split.js';
import { createProfile, listProfiles, playProfileLine, readProfile, recordProfileLine, say, setSpeechBackend, setProfileLineText, setSpeechEnabled, setSpeechVoice, speechStatus, stopSpeaking } from './services/speech.js';
import { setSessionFilter } from './services/activity-feed.js';
import { desktopStatus, haltPlan, listApps, listDesktopWindows, runPlan, setDesktopEnabled } from './services/desktop.js';
// fork H, 2026-09-26: TRAIN ACTION.
import { listSavedActions, recordStatus, runSavedAction, saveAction, startRecording, stopRecording } from './services/action-recorder.js';
import { converse, jarvisConversation } from './services/converse.js';
import { planAndRun } from './services/planner.js';
import { noteVisit, readVisits } from './services/visits.js';
import { refuseDialogWhenRemote, runAsRemote } from './services/remote-context.js';
import { applyLinkSettings, linkStatus, pairWithPrimary, runSplitTests, unpairFromPrimary } from './services/link.js';
import { forgetPcPage, isLinkSender, showLinkWindow } from './services/satellite-window.js';
import { avatarDir, loadAvatar } from './services/avatar-frames.js';
import { avatarsEnabled, faceCount, openPreviewFace, refreshFaces } from './services/avatar-window.js';
import { watchNodeMoods } from './services/avatar-mood.js';
import { setAvatarWindowsEnabled } from './services/settings.js';
import { runTaskNow, taskStatus } from './services/scheduler.js';
import { autostartState, setAutostart } from './services/autostart.js';
import { checkForUpdate, installUpdate, updateStatus } from './services/updater.js';
import { writeJournalNote } from './services/journal.js';
import { buildNodeFromPrompt } from './services/node-builder.js';
import { resolveNodeTarget, resolveValue } from './services/target-resolver.js';
import { claimAwaySubsession, markActivity } from './services/activity.js';
import { enterAway, getAwayStatus, refreshAwayStatus, wake } from './services/presence.js';
import { setAwaySettings, setUiScale } from './services/settings.js';
import { minimizeWindow, toggleMaximize, windowState } from './services/window-controls.js';
// docs/13: gesture control of the desktop. User-only; the board and the JARVIS window.
import { checkGestureOs, gestureOsStatus, pauseGestureOs, rearmGestureOs, resumeGestureOs, setGestureOsEnabled } from './services/gesture-os.js';
// docs/14 § Presence: live hands for the Workbench follow the JARVIS window's Workbench layout. No channel of their own.
import { workbenchHandsFollow } from './services/workbench-hands.js';
import { workbenchWorldFollow } from './services/workbench-world.js';
// Wave 3 (2026-11-30): what changed and the agents follow the globe too; the stations ride the layout's
// request; a deed and a tick are the JARVIS window's alone (WORKBENCH_METHODS, checked in `registerIpc`).
import { workbenchSinceFollow } from './services/workbench-since.js';
import { workbenchAgentsFollow } from './services/workbench-agents.js';
import { keepStations, withStations } from './services/workbench-stations.js';
import { vouchWorkbenchControl, workbenchDeed } from './services/workbench-door.js';
import { workbenchTick } from './services/workbench-ticks.js';
import { FORCED_MAX_AGE_MS, matrixFor, vaultGraphFor, type MatrixDeps } from './services/vault-graph.js';
import { vaultLinksApplyFor, vaultLinksPlanFor, vaultLinksUndoFor } from './services/vault-links.js';
import { isPlaceKind, type MatrixPlace } from '@shared/matrix-focus.js';

/**
 * Handlers, one per allowlisted channel. The type says every channel in CHANNELS must have one
 * and that its argument and return types match packages/shared/ipc.ts — so a channel added to
 * the allowlist without a handler is a typecheck failure, not a runtime "no handler registered".
 */
type Handlers = {
  [K in Channel]: (...args: Parameters<SkynetApi[K]>) => ReturnType<SkynetApi[K]> | Promise<ReturnType<SkynetApi[K]>>;
};

/**
 * Put a new node on a board.
 *
 * A function rather than an inline handler because the agent path needs it too, and it needs it
 * attributed differently. The history says who did what — the activity feed, the undo tooltip and
 * `docs/07`'s audit story all rest on that — so "the renderer called it, therefore William did it"
 * stops being true the moment JARVIS Prime can call it as well. The actor is a parameter, and the
 * two callers each pass the truth.
 */
function addNode(
  boardId: string,
  kind: Parameters<SkynetApi['node:add']>[1],
  pos: { x: number; y: number },
  fields: Partial<BoardNode> | undefined,
  actor: Actor
): ReturnType<SkynetApi['node:add']> {
  const load = loadBoard(boardId);
  if (!load.ok) return { ok: false, error: load.error };
  const node = makeNode(load.board, kind, pos);

  /*
   * A deliberately tiny allowlist. The palette needs to say WHICH decor part it is placing and
   * nothing else; everything else about a new node is decided by the factory or by the editor
   * afterwards. Accepting an arbitrary patch here would make `node:add` a second, unvalidated
   * way to write board JSON straight out of the renderer — or out of an agent.
   */
  if (fields?.part && isDecorPart(fields.part)) node.part = fields.part;

  /*
   * A printed kind (note.silk, group.zone) is placed exactly where it was asked for. It has no
   * footprint on the grid and never collides, so looking for "free space" would move a bracket
   * away from the cluster it was drawn around — which is the one thing it must not do.
   */
  const printed = kind === 'note.silk' || kind === 'group.zone';
  if (!printed) {
    const fp = node.footprint ?? DEFAULT_FOOTPRINT[kind];
    const free = findFreeSpaceOnBoard(load.board, fp, node.pos);
    if (!free) return { ok: false, error: 'NO FREE GRID SPACE ON THIS BOARD' };
    node.pos = free;
  }

  const result = applyCommand({
    command: { type: 'node.create', boardId, node },
    actor,
    label: `add ${kind}`
  });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, nodeId: node.id };
}

/**
 * `session:start`, from the board (or a phone) and from an agent. It opens in the console whenever
 * the console can run here, and never as a second session (packages/shared/launch-route.ts,
 * 2026-12-05). A click of his shows the console with that agent's tab in front, as the old popout
 * window put itself in front; an agent's call does not take the screen from him. An agent's task is
 * still never typed into a running session (no `deliver`): agent to agent goes through the comms tools.
 */
async function startFromBoard(
  boardId: string,
  nodeId: string,
  options: Parameters<SkynetApi['session:start']>[2],
  show: boolean
): Promise<SessionStartResult> {
  const result = await startSession(boardId, nodeOrThrow(boardId, nodeId), {
    fresh: options?.fresh ?? false,
    ...(options?.prompt ? { prompt: options.prompt } : {})
  });
  if (show && result.ok && result.session.mode === 'embedded') showAgentInConsole(boardId, nodeId);
  return result;
}

/**
 * A new agent for a folder, from the console's ADD AGENT (docs/12).
 *
 * Bound to reality before it exists: the folder must be one `agentCandidates` lists (directly
 * under a dev root, on disk, not already an agent's). The node goes on the root board through the
 * command bus like any other, so the board validates it, snapshots first, and Ctrl+Z there removes it.
 */
function addAgentNode(path: string): { ok: boolean; error?: string; boardId?: string; nodeId?: string } {
  if (!isCandidate(path)) return { ok: false, error: 'THAT FOLDER IS NOT UNDER A DEV ROOT, OR ALREADY HAS AN AGENT' };
  const load = loadBoard('root');
  if (!load.ok) return { ok: false, error: load.error };
  const node = makeNode(load.board, 'agent.code', { x: 6, y: 6 });
  node.name = agentNameFor(basename(path.replace(/\\/g, '/')));
  node.id = freeNodeId(load.board, 'agent.code', node.name);
  node.cwd = path.replace(/\\/g, '/');
  node.launch = 'popout';
  const free = findFreeSpaceOnBoard(load.board, node.footprint ?? DEFAULT_FOOTPRINT['agent.code'], node.pos);
  if (!free) return { ok: false, error: 'NO FREE GRID SPACE ON THE ROOT BOARD' };
  node.pos = free;
  const result = applyCommand({ command: { type: 'node.create', boardId: 'root', node }, actor: 'user', label: `add agent ${node.name}` });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, boardId: 'root', nodeId: node.id };
}

/**
 * Sketch a recommended node. Shared by the renderer and the agent path, each passing the truth
 * about who is asking — the signature on a phantom decides who may later withdraw it.
 */
function proposePhantom(
  boardId: string,
  proposal: PhantomProposal,
  actor: Actor
): ReturnType<SkynetApi['phantom:propose']> {
  const load = loadBoard(boardId);
  if (!load.ok) return { ok: false, error: load.error };
  let phantom;
  try {
    // A phone, a spoken command and a gesture are all William's own hand: signed as his.
    phantom = phantomFromProposal(load.board, proposal, asWilliam(actor), new Date().toISOString());
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const result = applyCommand({
    command: { type: 'phantom.propose', boardId, phantom },
    actor,
    label: `recommend ${phantom.name}`
  });
  return result.ok ? { ok: true, phantomId: phantom.id } : { ok: false, error: result.error };
}

/**
 * William's tick on a recommended node: build the real node with the same factory `node:add` uses
 * (so its id and designator follow the room's conventions), put it where the phantom was drawn or
 * the nearest free spot if something has moved in since, wire it as sketched, and hand the whole
 * thing to the bus as ONE command. User only — see AGENT_METHODS.
 */
function approvePhantom(boardId: string, phantomId: string): ReturnType<SkynetApi['phantom:approve']> {
  const load = loadBoard(boardId);
  if (!load.ok) return { ok: false, error: load.error };
  const phantom = (load.board.phantoms ?? []).find((p) => p.id === phantomId);
  if (!phantom) return { ok: false, error: `NO SUCH RECOMMENDED NODE — "${phantomId}"` };

  const base = makeNode(load.board, phantom.kind, phantom.pos);
  base.id = freeNodeId(load.board, phantom.kind, phantom.name);
  const node = nodeFromPhantom(phantom, base);

  const { next: without } = withoutPhantom(load.board, phantomId);
  const spot = findPhantomSpot(without, node.kind, node.footprint ?? DEFAULT_FOOTPRINT[node.kind], node.pos);
  if (!spot) return { ok: false, error: 'NO FREE GRID SPACE ON THIS BOARD' };
  node.pos = spot;

  const edges = edgesFromPhantom(load.board, phantom, node.id);
  const result = applyCommand({
    command: { type: 'phantom.approve', boardId, phantomId, node, edges },
    actor: 'user',
    label: `approve ${node.name}`
  });
  return result.ok ? { ok: true, nodeId: node.id } : { ok: false, error: result.error };
}

/**
 * Activate a node's target.
 *
 * Shared, and taking an ACTOR, for the same reason `addNode` does: what a click may do without
 * asking is not the same as what an agent may do without asking. `confirmBeforeLaunch: false` is
 * the user saying "stop asking me about this one", and board JSON is agent-writable — so the flag
 * is honoured for 'user' and ignored for 'agent'. See `trustedByUser` in services/shell-opener.ts.
 */
async function openNode(
  boardId: string,
  nodeId: string,
  by: Actor
): Promise<Awaited<ReturnType<SkynetApi['node:open']>>> {
  const node = nodeOrThrow(boardId, nodeId);

  /*
   * A monitor.system node points at nothing on disk: it IS the reading. So activating it opens the
   * system monitor panel rather than failing with "POINTS AT NOTHING", which is what a double-click
   * on the PSU used to say. For the user only: an agent has `hardware:snapshot` for the numbers, and
   * a panel popping up in front of William because an agent asked would be a surprise with no purpose.
   */
  if (node.kind === 'monitor.system' && by === 'user') {
    const win = boardWindow();
    const target = resolveNodeTarget(node);
    if (!win) return { ok: false, action: 'blocked', target, error: 'NO BOARD WINDOW TO OPEN THE MONITOR IN' };
    win.webContents.send('monitor:open', {
      boardId,
      nodeId,
      name: node.designator ? `${node.designator} ${node.name}` : node.name
    });
    return { ok: true, action: `opened the system monitor (${node.name})`, target };
  }

  /*
   * A calendar pane opens the week view, `schedule/week.html`, as a document node would: through
   * openTarget, so the same resolution, the same confirm policy and the same "not there yet"
   * answer apply. The pane itself has no target of its own; it IS the week (calendar-face.ts).
   */
  if (node.kind === 'panel.calendar') {
    const weekView: BoardNode = {
      ...node,
      kind: 'file.document',
      path: '%SKYNET%/schedule/week.html',
      openWith: 'default'
    };
    const result = await openTarget(weekView, by);
    const missing = result.target.state === 'missing';
    return {
      ok: result.ok,
      action: result.ok ? `opened the week view (${node.name})` : result.action,
      target: result.target,
      ...(result.error || missing ? { error: missing ? 'NO WEEK VIEW YET — RUN npm run schedule:week IN THE SKYNETOS FOLDER' : result.error } : {})
    };
  }

  /*
   * A journal task (a task.scheduled with a vault): a click writes today's journal note into
   * William's Obsidian vault now. There is no scheduler yet (M8), so the click IS the run. User
   * only: it writes into his vault, and an agent asking it to would be a note he did not ask for.
   */
  if (node.kind === 'task.scheduled' && node.journalVault && by === 'user') {
    const target = resolveNodeTarget(node);
    const written = writeJournalNote(node);
    return written.ok
      ? { ok: true, action: written.action, target }
      : { ok: false, action: 'journal', target, error: written.error ?? 'COULD NOT WRITE THE JOURNAL NOTE' };
  }

  const result = await openTarget(node, by);
  return {
    ok: result.ok,
    action: result.action,
    target: result.target,
    ...(result.error ? { error: result.error } : {})
  };
}

function nodeOrThrow(boardId: string, nodeId: string): BoardNode {
  const load = loadBoard(boardId);
  if (!load.ok) throw new Error(load.error);
  const node = findNode(load.board, nodeId);
  if (!node) throw new Error(`NO SUCH NODE — "${nodeId}" on board "${boardId}"`);
  return node;
}

/**
 * THE MATRIX's focus, from what main already holds (2026-12-05; `vault:matrix`). A node is turned into
 * a folder or a file only by its board entry, as this machine runs it: never by a path a window sent.
 */
function matrixPlace(boardId: string, node: BoardNode): MatrixPlace | null {
  if (!isPlaceKind(node.kind)) return null;
  const target = resolveNodeTarget(node.kind === 'agent.code' ? withMachineFolders(boardId, node) : node);
  if ((target.state !== 'ok' && target.state !== 'outside-dev-root') || !target.resolved || target.kind === 'url') return null;
  return { boardId, nodeId: node.id, label: node.name, at: target.resolved };
}
const MATRIX_DEPS: MatrixDeps = {
  session: (id) => {
    const s = listSessions().find((x) => x.id === id || (x.claudeSessionId !== null && x.claudeSessionId === id));
    return s ? { boardId: s.boardId, nodeId: s.nodeId } : null;
  },
  boardSelected: () => {
    const context = boardContext();
    return context?.selected ? { boardId: context.boardId, nodeId: context.selected.id } : null;
  },
  consoleMain: () => {
    const main = consoleRoster().find((a) => a.main);
    return main ? { boardId: main.boardId, nodeId: main.nodeId } : null;
  },
  place: ({ boardId, nodeId }) => {
    const load = loadBoard(boardId);
    const node = load.ok ? findNode(load.board, nodeId) : undefined;
    return node ? matrixPlace(boardId, node) : null;
  },
  places: () => listBoards().flatMap((boardId) => {
    const load = loadBoard(boardId);
    return load.ok ? load.board.nodes.map((node) => matrixPlace(boardId, node)).filter((p): p is MatrixPlace => p !== null) : [];
  })
};

const handlers: Handlers = {
  'board:load': (boardId) => loadBoard(boardId),

  'board:loadRoom': (boardFile) => loadBoardByFile(boardFile),

  'board:list': () => listBoards(),
  // 2026-09-27: what the conversation can see. The board window alone (checked in registerIpc).
  'board:context': (ctx) => setBoardContext(ctx),

  'display:info': () => {
    const win = boardWindow();
    const display = win ? screen.getDisplayNearestPoint(win.getBounds()) : screen.getPrimaryDisplay();
    const scaleFactor = display.scaleFactor || 1;
    return {
      scaleFactor,
      appliedZoomFactor: win ? win.webContents.getZoomFactor() : 1,
      workArea: { width: display.workArea.width, height: display.workArea.height },
      uiScale: getSettings().uiScale
    };
  },

  // User only, both: an agent can never make SkynetOS start itself. See services/autostart.ts.
  'app:autostart': () => autostartState(),
  'app:setAutostart': (on) => setAutostart(on === true),

  // Program updates. Status is read-only; check and install are user-only (not in AGENT_METHODS
  // or REMOTE_METHODS). See services/updater.ts.
  'update:status': () => updateStatus(),
  'update:check': () => checkForUpdate(),
  'update:install': () => installUpdate(),

  'app:version': () => ({
    app: app.getVersion(),
    electron: process.versions['electron'] ?? 'unknown',
    chrome: process.versions['chrome'] ?? 'unknown',
    node: process.versions['node'] ?? 'unknown'
  }),

  'settings:read': () => {
    const s = getSettings();
    return {
      devRoots: s.devRoots,
      reducedMotion: s.reducedMotion,
      streamMode: s.streamMode,
      confirmAllLaunches: s.confirmAllLaunches,
      plan: s.plan,
      tokenBudget: s.tokenBudget
    };
  },

  // User only (2026-09-27): the chrome's scale, clamped to auto/1/2/3. See services/settings.ts.
  'settings:setUiScale': (scale) => setUiScale(scale),

  // The board window's frame. Board window only: WINDOW_METHODS, checked in registerIpc below.
  'window:maximize': () => toggleMaximize(),
  'window:minimize': () => minimizeWindow(),
  'window:state': () => windowState(),

  'settings:setPlan': (plan, tokenBudget) => {
    const result = setUsagePlan(
      plan !== null && isPlanId(plan) ? plan : null,
      tokenBudget
    );
    // The usage cache holds per-window scans; the budget does not affect them, but the window
    // length can change with a settings reload, so it is cleared rather than left to go subtly
    // stale.
    if (result.ok) clearUsageCache();
    return result;
  },

  // User only. The weekly figures are computed on every read, so there is no cache to clear.
  'settings:addUsageReadings': (readings) => {
    const r = readings && typeof readings === 'object' ? readings : {};
    const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
    const result = addWeeklyReadings({ all: num(r.all), top: num(r.top) });
    return result.ok ? { ok: true } : { ok: false, error: result.error ?? 'COULD NOT SAVE THE READINGS' };
  },

  'target:resolveNode': (boardId, nodeId) => ({
    nodeId,
    target: resolveNodeTarget(nodeOrThrow(boardId, nodeId))
  }),

  'target:resolveBoard': (boardId) => {
    const load = loadBoard(boardId);
    if (!load.ok) return [];
    return load.board.nodes.map((node) => ({ nodeId: node.id, target: resolveNodeTarget(node) }));
  },

  'target:verify': (control, value, context) => resolveValue(control, value, context as BoardNode | undefined),

  'pick:target': (request) => pick(request),

  'mosaic:forNode': (boardId, nodeId, slot) => {
    const load = loadBoard(boardId);
    if (!load.ok) return { ok: false, error: load.error };
    const node = findNode(load.board, nodeId);
    if (!node) return { ok: false, error: `NO SUCH NODE — "${nodeId}"` };
    return mosaicForNode(load.board, node, slot ?? 'face');
  },

  'mosaic:boardTile': (boardId) => {
    const load = loadBoard(boardId);
    if (!load.ok) return { ok: false, error: load.error };
    return mosaicForBoardTile(load.board);
  },

  'usage:summary': () => readUsage(),

  'usage:routes': (boardId) => usageRoutes(boardId),

  'hardware:snapshot': (options) => hardwareSnapshot(options?.light ? { light: true } : {}),

  // Away (sleep) mode. User only, all four: see AGENT_METHODS and docs/07.
  'away:status': () => getAwayStatus(),
  'away:sleepNow': () => enterAway('manual', 0),
  'away:wake': () => wake('renderer'),
  'away:setMode': (patch) => {
    const result = setAwaySettings(patch ?? {});
    if (result.ok) refreshAwayStatus();
    return result;
  },

  'models:status': () => fableStatus(),

  'models:setFableReset': (iso) => {
    const result = setFableResetsAt(iso);
    // The next status read must see the new time, not a reading cached before it existed.
    if (result.ok) clearModelCache();
    return result;
  },

  // User only: none of these is in AGENT_METHODS. See services/prompt-send.ts.
  'prompt:pickFiles': () => pickPromptFiles(),
  'prompt:describeFiles': (paths) => describePromptFiles(Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []),
  'prompt:send': (request) => sendPrompt(request),
  'prompt:build': (request) => buildNodeFromPrompt(request),

  'mailbox:list': (side) => listMail(side),
  'mailbox:send': (side, message) => sendMail(side, message),
  'mailbox:archive': (side, file) => archiveMail(side, file),

  'session:start': (boardId, nodeId, options) => startFromBoard(boardId, nodeId, options, true),

  'session:stop': (sessionId) => stopSession(sessionId),

  // The console (docs/12). Always embedded; a task for a session already running is sent into it.
  'console:roster': () => consoleRoster(),
  'console:status': () => agentStatuses(),
  'console:start': (boardId, nodeId, options) =>
    startSession(boardId, nodeOrThrow(boardId, nodeId), {
      embedded: true,
      deliver: true,
      fresh: options?.fresh ?? false,
      ...(options?.prompt ? { prompt: options.prompt } : {})
    }),
  'console:buffer': (sessionId) => agentBuffer(String(sessionId)),
  'console:write': (sessionId, data) => writeAgent(String(sessionId), data),
  // HIS OWN LINE, from the console's prompt box (or a paired device's): the one caller of `sendOwnLine`.
  // Everything else that types into a session goes through `sendToAgent`, which is "from outside" and
  // refuses a turn in flight (review 4, 2026-11-30). The sender rule above keeps this to the console window.
  'console:send': (sessionId, text) => sendOwnLine(String(sessionId), text),
  'console:resize': (sessionId, cols, rows) => resizeAgent(String(sessionId), Number(cols), Number(rows)),
  'console:seen': (sessionId) => { markAgentSeen(String(sessionId)); return { ok: true }; },
  'console:showBoard': () => { showBoard(); return { ok: true }; },
  'console:voice': (op) => runConsoleVoice(op),

  // Slice 2 (services/console-extras.ts, services/console-prefs.ts).
  'console:env': () => consoleEnv(),
  'console:prefs': () => consolePrefs(),
  'console:choose': (boardId, nodeId, patch) => { nodeOrThrow(boardId, nodeId); return chooseForAgent(boardId, nodeId, patch); },
  'console:setMain': (boardId, nodeId) => setMainAgent(boardId, nodeId),
  'console:feed': (sessionId) => agentFeed(String(sessionId)),
  'console:ci': (boardId, nodeId, force) =>
    ciFor(consoleRoster().find((a) => a.boardId === boardId && a.nodeId === nodeId), force === true),
  'console:vault': (boardId, nodeId, force) =>
    vaultGraphFor(consoleRoster().find((a) => a.boardId === boardId && a.nodeId === nodeId)?.cwd ?? null, force === true ? { maxAgeMs: FORCED_MAX_AGE_MS } : {}),
  'console:upload': (chunk) => receiveUpload(chunk),
  'console:groupSave': (group) => saveGroup(group),
  'console:groupRemove': (groupId) => removeGroup(String(groupId)),
  'console:groupPost': (groupId, text) => postToGroup(String(groupId), text),
  'console:groupFeed': (groupId) => groupFeed(String(groupId)),
  'console:candidates': () => agentCandidates(),
  'console:addAgent': (path) => addAgentNode(String(path)),
  'console:loadout': (boardId, nodeId) =>
    loadoutView(consoleRoster().find((a) => a.boardId === boardId && a.nodeId === nodeId)?.cwd ?? null),
  'console:setFolders': (boardId, nodeId, change) => { nodeOrThrow(boardId, nodeId); return setFoldersFor(boardId, nodeId, change ?? {}); },
  'console:restart': (boardId, nodeId) => { nodeOrThrow(boardId, nodeId); return restartAgent(boardId, nodeId); },
  'console:browse': (path) => browseFolders(path),
  'console:requests': () => openRequests(),
  'console:answerRequest': (id, grant, note) => answerRequest(id, grant, note),
  'console:openUrl': (url) => {
    if (!isGithubUrl(String(url))) return { ok: false, error: 'ONLY github.com PAGES ARE OPENED FROM THE QUEUE' };
    void shell.openExternal(String(url));
    return { ok: true };
  },
  // JARVIS Voice's conversation, read-only, for the console's JARVIS pane (CONSOLE_ONLY; not remote).
  'console:jarvis': (limit) => jarvisConversation(limit),
  // Linking the notes of the vault an agent works in (CONSOLE_ONLY; not remote, not an agent's). By node, never a path;
  // APPLY and UNDO ask in the themed window before they write (src/main/services/vault-links.ts).
  'console:vaultLinksPlan': (boardId, nodeId) =>
    vaultLinksPlanFor(consoleRoster().find((a) => a.boardId === boardId && a.nodeId === nodeId)?.cwd ?? null),
  'console:vaultLinksApply': (boardId, nodeId, runId) =>
    vaultLinksApplyFor(consoleRoster().find((a) => a.boardId === boardId && a.nodeId === nodeId)?.cwd ?? null, runId),
  'console:vaultLinksUndo': (boardId, nodeId) =>
    vaultLinksUndoFor(consoleRoster().find((a) => a.boardId === boardId && a.nodeId === nodeId)?.cwd ?? null),

  // Agent to agent: reached through callAsAgent only (the sender check below refuses a window).
  'agent:send': (to, message, fromSession) => agentSend(to, message, fromSession),
  'agent:roster': (fromSession) => agentRosterForAgents(fromSession),
  'group:read': (fromSession) => groupReadForAgent(fromSession),
  'agent:request': (kind, what, why, fromSession) => agentRequest(kind, what, why, fromSession),

  'session:list': () => listSessions(),

  /**
   * The command to reattach to this node's conversation by hand. docs/03 lists "Copy resume
   * command" in the right-click menu, and it is the escape hatch when the launcher itself is
   * the thing that is broken.
   */
  'session:resumeCommand': (boardId, nodeId) => {
    const node = nodeOrThrow(boardId, nodeId);
    const id = lastClaudeSessionId(boardId, nodeId);
    if (!id || !node.cwd) return null;
    return resumeCommandLine(node.cwd, id);
  },

  /**
   * A plain shell in a node's directory. The board's missing verb: until now the only thing that
   * could open a console was an agent chip, and `openWith: 'terminal'` answered "arrives at M3".
   */
  'terminal:open': (boardId, nodeId, options) =>
    openNodeTerminal(nodeOrThrow(boardId, nodeId), { elevated: options?.elevated === true }),

  'service:start': (boardId, nodeId) => startService(boardId, nodeOrThrow(boardId, nodeId)),
  'service:stop': (boardId, nodeId) => stopService(boardId, nodeId),
  'service:list': () => listServices(),
  'service:tail': (boardId, nodeId) => serviceTail(boardId, nodeId),

  'artifact:resolve': async (boardId, nodeId) => {
    const load = loadBoard(boardId);
    if (!load.ok) throw new Error(load.error);
    return resolveArtifact(load.board, nodeOrThrow(boardId, nodeId));
  },

  'artifact:resolveBoard': async (boardId) => {
    const load = loadBoard(boardId);
    if (!load.ok) return [];
    return resolveBoardArtifacts(load.board);
  },

  'drag:startFile': async (boardId, nodeId, ..._rest) => {
    void _rest;
    const load = loadBoard(boardId);
    if (!load.ok) return { ok: false, error: load.error };
    const win = boardWindow();
    if (!win) return { ok: false, error: 'NO WINDOW' };
    return startDragOut(win.webContents, load.board, nodeId);
  },

  // Read-only and scoped to the node's root; in AGENT_METHODS. See services/explorer.ts.
  'explorer:list': (boardId, nodeId, rel) =>
    listExplorer(nodeOrThrow(boardId, nodeId), typeof rel === 'string' ? rel : null),

  // User only, both: one runs the default app (confirmed for anything that runs code), the other
  // hands a file to whatever the OS drops it on.
  'explorer:open': (boardId, nodeId, rel, mode) =>
    openExplorerItem(
      nodeOrThrow(boardId, nodeId),
      typeof rel === 'string' ? rel : '',
      mode === 'reveal' || mode === 'notepadpp' || mode === 'obsidian' ? mode : 'open'
    ),

  'explorer:drag': async (boardId, nodeId, rel) => {
    const win = boardWindow();
    if (!win) return { ok: false, error: 'NO WINDOW' };
    return dragExplorerItem(win.webContents, nodeOrThrow(boardId, nodeId), typeof rel === 'string' ? rel : '');
  },

  'ingest:classify': (paths) => paths.map((p) => classify(p)).filter((s): s is NonNullable<typeof s> => s !== null),

  'ingest:create': (boardId, suggestion, pos) => {
    const load = loadBoard(boardId);
    if (!load.ok) return { ok: false, error: load.error };
    const existing = new Set(load.board.nodes.map((n) => n.id));
    const free = findFreeSpaceOnBoard(load.board, suggestion.footprint, pos);
    if (!free) return { ok: false, error: 'NO FREE GRID SPACE ON THIS BOARD' };
    const node = suggestionToNode(suggestion, free, existing);
    const result = applyCommand({
      command: { type: 'node.create', boardId, node },
      actor: 'user',
      label: `drop in ${node.name}`
    });
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, nodeId: node.id };
  },

  'watch:board': async (boardId) => {
    const load = loadBoard(boardId);
    if (!load.ok) return { watched: 0, polled: 0, waiting: 0 };
    return watchBoard(load.board);
  },

  'node:add': (boardId, kind, pos, fields) => addNode(boardId, kind, pos, fields, 'user'),

  'phantom:list': (boardId) => {
    const load = loadBoard(boardId);
    return load.ok ? (load.board.phantoms ?? []) : [];
  },
  'phantom:propose': (boardId, proposal) => proposePhantom(boardId, proposal, 'user'),
  'phantom:approve': (boardId, phantomId) => approvePhantom(boardId, phantomId),
  'phantom:dismiss': (boardId, phantomId) => {
    const result = applyCommand({
      command: { type: 'phantom.dismiss', boardId, phantomId },
      actor: 'user',
      label: `dismiss recommendation ${phantomId}`
    });
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  },

  'node:paste': (boardId, clip, anchor) => pasteNodes(boardId, clip, anchor, 'user'),

  'jarvis:summon': (boardId, nodeId, directive) => summonJarvis(boardId, nodeId, directive),

  'avatar:frames': (name) => loadAvatar(typeof name === 'string' ? name : undefined),

  'avatar:status': () => ({ enabled: avatarsEnabled(), faces: faceCount(), folder: avatarDir() }),

  'avatar:preview': () => openPreviewFace(),

  'avatar:watchNodes': (boardId, nodeIds) =>
    watchNodeMoods(typeof boardId === 'string' ? boardId : '', Array.isArray(nodeIds) ? nodeIds : []),

  'avatar:setEnabled': (on) => {
    const result = setAvatarWindowsEnabled(on === true);
    if (result.ok) refreshFaces();
    return { ...result, enabled: avatarsEnabled() };
  },

  'task:status': (boardId, nodeId) => taskStatus(boardId, nodeId),

  'task:runNow': (boardId, nodeId) => runTaskNow(boardId, nodeId),

  'finance:status': () => financeStatus(),
  // The merged calendar. Board window only (checked in registerIpc); in neither allowlist.
  'schedule:calendar': () => calendarStatus(),

  'node:open': async (boardId, nodeId) => {
    const result = await openNode(boardId, nodeId, 'user');
    // Counted for the MATRIX, where a file floats higher the more it is opened (services/visits.ts).
    if (result.ok) noteVisit(boardId, nodeId);
    return result;
  },

  'node:visits': () => readVisits(),

  'command:apply': (request) => apply(request),

  'command:undo': () => undo(),
  'command:redo': () => redo(),
  'command:history': () => historyStatus(),

  /**
   * docs/07: deleting a node, edge or room "always requires explicit approval in the UI. No auto
   * policy can override this." The approval is a separate modal window, deliberately — an in-page
   * confirm could be dismissed by a stray keypress, and this is the one gate that must not be.
   * Since 2026-09-26 that window is SkynetOS's own (services/confirm-window.ts), with the same
   * refusal default and the same one answer.
   */
  'command:confirmDestructive': async (summary, detail) => {
    refuseDialogWhenRemote('a deletion');
    const win = boardWindow();
    const { response } = await confirmThemed(win ?? null, {
      kind: 'danger',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Confirm deletion',
      message: summary,
      detail: `${detail}\n\nA snapshot of every board file is written to board/.snapshots/ first, and Ctrl+Z undoes this.`
    });
    return response === 0;
  },

  // Remote (docs/08). Desktop-only: in neither AGENT_METHODS nor REMOTE_METHODS.
  'remote:status': () => remoteStatus(),
  'remote:setEnabled': (on) => setRemoteEnabled(on === true),
  'remote:pairCode': () => createPairCode(),
  'remote:revoke': (deviceId) => revokeDevice(String(deviceId)),
  'remote:tailscaleServe': () => runTailscaleServe(),

  // The link (docs/15-LINK.md). Desktop-only: in neither AGENT_METHODS nor REMOTE_METHODS.
  'link:status': () => linkStatus(),
  'link:set': async (patch) => {
    const applied = await applyLinkSettings((patch && typeof patch === 'object' ? patch : {}) as { role?: unknown; primaryUrl?: unknown; wslRunner?: unknown });
    // A new address or a machine that is no longer a satellite holds no token: its page's copy goes too.
    if (applied.ok && applied.settings.role === 'satellite' && !applied.paired) forgetPcPage();
    return applied;
  },
  'link:pair': async (code) => {
    const paired = await pairWithPrimary(String(code ?? ''));
    // Paired: the PC's console opens here at once, which is what the pairing was for.
    if (paired.ok) showLinkWindow('pc');
    return paired;
  },
  'link:unpair': () => {
    const done = unpairFromPrimary();
    forgetPcPage();
    return done;
  },
  'link:runTests': () => runSplitTests(),
  'link:show': (which) => showLinkWindow(which === 'local' ? 'local' : 'pc'),

  // Manual (gesture) control. Desktop-only, and `vision:*` is refused from any sender but the
  // vision window itself — see registerIpc below.
  'gesture:status': () => visionStatus(),
  'gesture:setEnabled': (on) => setVisionEnabled(on === true),
  'vision:report': (report) => reportVision(report),
  'vision:events': (events) => visionEvents(Array.isArray(events) ? events : []),

  // The gesture catalogue and the camera calibration. `gesture:addSample` and
  // `gesture:saveCalibration` are refused from anything but the vision page (see registerIpc).
  'gesture:library': () => gestureLibrary(),
  'gesture:saveGesture': (input) => saveGesture(input),
  'gesture:deleteGesture': (id) => deleteGesture(String(id)),
  'gesture:addSample': (input) => addGestureSample(input),
  'gesture:resetSamples': (id) => resetGestureSamples(String(id)),
  'gesture:dropSample': (input) => dropGestureSample(String(input?.gestureId ?? ''), String(input?.sampleId ?? '')),
  'gesture:setFrames': (input) => setGestureFrames(String(input?.gestureId ?? ''), input?.frames ?? 1),
  'gesture:setMode': (input) => setGestureMode(String(input?.gestureId ?? ''), input?.mode ?? 'one'),
  'gesture:setTravel': (input) => setGestureTravel(String(input?.gestureId ?? ''), input?.travel === true),
  'gesture:analysis': () => gestureAnalysis(),
  'gesture:tune': () => tuneGestureLibrary(),
  'gesture:health': () => gestureHealthReport(),
  'gesture:repair': () => repairGestureLibrary(),
  'gesture:calibration': () => gestureCalibration(),
  'gesture:saveCalibration': (profile) => saveCalibration(profile),
  'gesture:train': (on) => setTrainMode(on === true),
  'voice:status': () => voiceStatus(),
  'voice:setEnabled': (on) => setVoiceEnabled(on === true),
  // A typed command takes the spoken path: through the turn engine (held while a turn is busy,
  // "stop" obeyed at once), then to the board as if it had been heard (docs/11 § One turn at a time).
  // 2026-11-11 (docs/11 § Voice only): no longer needs a board window. With none, main acts on the
  // line itself (services/voice-only.ts); only the board and the JARVIS window can call this at all.
  'voice:typed': (text) => {
    const line = typeof text === 'string' ? text.trim() : '';
    if (!line) return { ok: false };
    turnSentence(line.slice(0, 600), { confidence: 1, ms: 0, origin: 'typed' });
    return { ok: true };
  },
  // 2026-09-27, one turn at a time: user-only; turn:report is the board window's alone (below).
  'turn:state': () => turnState(),
  'turn:report': (report) => reportTurn(report),
  'turn:stop': () => stopTurn(),

  /* ── JARVIS Voice (docs/11-JARVIS-VOICE.md): all user-only, none in AGENT_METHODS or REMOTE_METHODS ── */
  'hologram:status': () => hologramStatus(),
  'hologram:setEnabled': (on) => setHologramEnabled(on === true),
  'hologram:minimize': () => minimizeHologram(),
  'hologram:open': () => openHologram(),
  'hologram:close': () => closeHologram(),
  'hologram:shutdown': () => shutdownHologram(),
  'hologram:setDesk': (on) => setHologramDesk(on === true),
  'hologram:setSize': (size) => setHologramSize(size),
  // 2026-11-30, the Workbench (docs/14): user-only; lays this window out on one display, or back.
  // docs/14 § Presence: the hands follow the GLOBE: the layout on, or the page's word that it is inside in the
  // window as it is (`inside`; no display could be filled). Then the desktop machine lets go and is kept paused,
  // and the window is sent `workbench:hands`. Out: the route goes back, and the machine stays paused.
  // The map follows the globe too (`workbench:world`, services/workbench-world.ts): hands first.
  // Wave 3: THE JARVIS WINDOW ALONE may ask (`registerIpc`, WORKBENCH_METHODS). The eight stations ride
  // this request and its answer (services/workbench-stations.ts): saved first, and a request that
  // carries nothing else lays nothing out. And when the request says where the globe IS (`on`,
  // `inside`), what changed since he left (`workbench:since`) and the agents (`workbench:agents`)
  // follow it: sent on the way in, every time it is asked; his leaving recorded on the way out.
  'hologram:setWorkbench': (req) => {
    const kept = keepStations(req);
    if (kept.alone) return withStations(hologramStatus(), kept);
    const status = setHologramWorkbench(req);
    workbenchHandsFollow(hologramWorkbenchHasHands());
    workbenchWorldFollow(status.workbench?.on === true);
    if (req?.on !== undefined || req?.inside !== undefined) {
      workbenchSinceFollow(hologramWorkbenchHasHands());
      workbenchAgentsFollow(hologramWorkbenchHasHands());
    }
    return withStations(status, kept);
  },
  // A deed from inside the globe (packages/shared/workbench-deeds.ts): the door refuses with the globe
  // outside, binds a brief to a sentence the voice pipeline heard, and only then performs it.
  'hologram:deed': (deed, by) => workbenchDeed(deed, by),
  // The wrist: one of six words, rate-limited in main; a haptic goes out only while the Workbench has the hands.
  'hologram:tick': (kind) => workbenchTick(kind),
  // 2026-12-05: the matrix beside the globe and in the Workbench's view. Read-only; held to two windows in registerIpc.
  'vault:matrix': (ask) => matrixFor(ask, MATRIX_DEPS),
  // 2026-09-27: the session picker; the feed refuses an id it has not seen.
  'hologram:setSessionFilter': (id) => setSessionFilter(id),
  // Gated in registerIpc: only the confirm window that owns `id` reaches this handler.
  'confirm:answer': (id, index) => answerConfirm(String(id), Number(index)),
  'converse:ask': (req) => converse(req?.text, req?.source === 'typed' ? 'typed' : 'voice'),
  'speech:status': () => speechStatus(),
  'speech:setEnabled': (on) => setSpeechEnabled(on === true),
  'speech:say': (req) => say(req),
  'speech:stop': () => stopSpeaking(),
  'speech:setBackend': (req) => setSpeechBackend(req),
  'speech:setVoice': (name) => setSpeechVoice(name),
  'profile:list': () => listProfiles(),
  'profile:read': (name) => readProfile(name),
  'profile:create': (name) => createProfile(name),
  'profile:record': (req) => recordProfileLine(req),
  'profile:play': (req) => playProfileLine(req),
  'profile:setText': (req) => setProfileLineText(req),
  'desktop:status': () => desktopStatus(),
  'desktop:setEnabled': (on) => setDesktopEnabled(on === true),
  'desktop:windows': () => listDesktopWindows(),
  'desktop:apps': () => listApps(),
  'desktop:run': (plan) => runPlan(plan),
  'desktop:halt': () => haltPlan(),
  // M13.3: user-only (the board's voice path; HOLOGRAM_ALLOWED grants the hologram window).
  'desktop:plan': (sentence) => planAndRun(typeof sentence === 'string' ? sentence : ''),
  // fork H, 2026-09-26: TRAIN ACTION, user-only (HOLOGRAM_ALLOWED grants the hologram window).
  'desktop:recordStart': () => startRecording(),
  'desktop:recordStop': () => stopRecording(),
  'desktop:recordStatus': () => recordStatus(),
  'desktop:actionSave': (req) => saveAction(req),
  'desktop:actionList': () => listSavedActions(),
  'desktop:actionRun': (req) => runSavedAction(typeof req?.id === 'string' ? req.id : ''),
  // fork G, 2026-09-26: user-only; the board and hologram windows only (HOLOGRAM_ALLOWED grants them).
  'hologram:control': (control) => sendHologramControl(control),
  'hologram:runAction': (name) => runNamedAction(typeof name === 'string' ? name : ''),
  'dictate:toggle': () => toggleDictation(),
  'dictate:status': () => dictateStatus(),
  // 2026-09-27: user-only; the board and hologram windows (HOLOGRAM_ALLOWED grants the latter).
  'dictate:setTarget': (req) => dictateSetTarget(req),
  'hologram:split': (req) => hologramSplit(req),
  'voice:captured': (capture) => voiceCaptured(capture),
  'voice:levels': (levels) => voiceLevels(levels),
  'voice:mic': (state) => voiceMic(state),

  /*
   * docs/13, gesture control of the desktop. USER-ONLY, every one: in neither AGENT_METHODS nor
   * REMOTE_METHODS (test/gesture-os-contract.test.ts), so `callAsAgent` and `callAsRemote` refuse
   * them before they reach here. `on === true` and nothing else switches it on (S5).
   */
  'gestureOs:status': () => gestureOsStatus(),
  'gestureOs:setEnabled': (on) => setGestureOsEnabled(on === true),
  'gestureOs:resume': (by) => resumeGestureOs(by),
  'gestureOs:pause': (by) => pauseGestureOs(by),
  'gestureOs:rearm': () => rearmGestureOs(),
  'gestureOs:check': () => checkGestureOs()
};

/**
 * Call a handler for a paired REMOTE device (the phone, the iPad, the laptop). docs/08.
 *
 * The remote twin of `callAsAgent`, for William on another screen rather than for an agent:
 *   1. REMOTE_METHODS only.
 *   2. The arguments are made safe first (prepareRemoteCall): `command:apply` is attributed to
 *      `remote` with any claimed approval stripped and deletions refused; a prompt carries no files.
 *   3. It runs inside `runAsRemote`, so anything that would put a native dialog on the PC's screen
 *      refuses with "confirm on the desktop" instead of waiting for a click nobody can see.
 * Using SkynetOS remotely is presence: away mode stays asleep while the phone is in use.
 */
export async function callAsRemote(channel: string, args: unknown[], deviceId: string): Promise<unknown> {
  if (!isRemoteMethod(channel)) {
    throw new Error(`"${channel}" IS NOT AVAILABLE FROM A REMOTE DEVICE — do this at the PC`);
  }
  const prepared = prepareRemoteCall(channel, args);
  if ('refuse' in prepared) throw new Error(prepared.refuse);
  markActivity();
  return runAsRemote(deviceId, async () => {
    // Attributed to the phone, not to "the renderer is always William at the PC".
    if (channel === 'node:add') {
      const [boardId, kind, pos, fields] = prepared.args as Parameters<SkynetApi['node:add']>;
      return addNode(boardId, kind, pos, fields, 'remote');
    }
    if (channel === 'node:paste') {
      const [boardId, clip, anchor] = prepared.args as Parameters<SkynetApi['node:paste']>;
      return pasteNodes(boardId, clip, anchor, 'remote');
    }
    const handler = handlers[channel as Channel] as (...a: unknown[]) => unknown;
    return await handler(...prepared.args);
  });
}

/**
 * Call a handler on behalf of an agent.
 *
 * Everything that arrives over the control channel comes through here, and it does two things the
 * renderer's path does not:
 *
 *   1. Refuses any method not in AGENT_METHODS.
 *   2. Rewrites a `command:apply` request so it cannot lie about itself. `actor` becomes 'agent'
 *      regardless of what was asked for — attribution is not the caller's to choose — and
 *      `approved` is stripped. That flag means "a human approved THIS command in THIS exchange",
 *      and an agent setting it for itself would turn the delete guard in command-bus.ts into a
 *      comment. Deletion still works; it comes back `needsApproval: true` and the user confirms it
 *      in the UI, which is what docs/07 asks for.
 */
export async function callAsAgent(method: string, params: unknown[]): Promise<unknown> {
  if (!isAgentMethod(method)) {
    throw new Error(`"${method}" IS NOT AVAILABLE TO AGENTS — see AGENT_METHODS in src/main/ipc.ts`);
  }

  // An agent working counts as presence: no away mode while one is busy on the board.
  markActivity();

  /*
   * While an away run is going, the sessions an agent may start are capped HERE, in main, not left
   * to the away prompt: none at level plan, at most two at level work. Outside an away run this
   * allows everything and counts nothing.
   */
  if (method === 'session:start') {
    const refusal = claimAwaySubsession();
    if (refusal) return { ok: false, error: refusal };
    // An agent starting another agent does not bring the console to the front over his work.
    const [boardId, nodeId, options] = params as Parameters<SkynetApi['session:start']>;
    return startFromBoard(boardId, nodeId, options, false);
  }

  if (method === 'command:apply') {
    const request = (params[0] ?? {}) as CommandRequest;
    const { approved: _discarded, ...rest } = request;
    return handlers['command:apply']({ ...rest, actor: 'agent' });
  }

  /*
   * `node:add` goes through the shared function rather than the handler, so the history records
   * that an AGENT added this node. The handler's job is to answer the renderer, and the renderer
   * is always William.
   */
  if (method === 'node:add') {
    const [boardId, kind, pos, fields] = params as Parameters<SkynetApi['node:add']>;
    return addNode(boardId, kind, pos, fields, 'agent');
  }

  /*
   * Same reason as `node:add`: activating a node runs something on this machine, and an agent must
   * not be able to skip the confirmation by clearing a flag in board JSON it can also write.
   */
  // A recommendation is signed by whoever made it, and that signature decides who may withdraw it.
  if (method === 'phantom:propose') {
    const [boardId, proposal] = params as Parameters<SkynetApi['phantom:propose']>;
    return proposePhantom(boardId, proposal, 'agent');
  }

  if (method === 'node:open') {
    const [boardId, nodeId] = params as Parameters<SkynetApi['node:open']>;
    return openNode(boardId, nodeId, 'agent');
  }

  const handler = handlers[method as Channel] as (...a: unknown[]) => unknown;
  return await handler(...params);
}

export function registerIpc(): void {
  for (const channel of CHANNELS) {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const handler = handlers[channel] as (...a: unknown[]) => unknown;
      try {
        /*
         * Which window asked. The board window may call anything in CHANNELS; the vision window may
         * call VISION_METHODS and nothing else, and nothing else may call VISION_METHODS.
         *
         * This used to be implied rather than enforced: only the board window had a preload, so
         * "the window that asked" was always the board window (services/main-window.ts). The vision
         * page needs the bridge to report gestures, so the implication no longer holds and the rule
         * is checked here instead — which is stronger, because it does not depend on which windows
         * happen to exist.
         */
        const fromVision = isVisionSender(event.sender);
        if (fromVision && !isVisionMethod(channel) && !isVisionShared(channel)) {
          throw new Error(`"${channel}" IS NOT AVAILABLE TO THE VISION PAGE — it may only report gestures and read the catalogue`);
        }
        if (!fromVision && isVisionMethod(channel)) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE VISION WINDOW`);
        }
        // The voice capture window: the same rule, in both directions (docs/07-SECURITY.md, Voice).
        const fromVoice = isVoiceSender(event.sender);
        if (fromVoice && !isVoiceMethod(channel)) {
          throw new Error(`"${channel}" IS NOT AVAILABLE TO THE VOICE WINDOW — it may only deliver a sentence`);
        }
        if (!fromVoice && isVoiceMethod(channel)) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE VOICE WINDOW`);
        }
        // The hologram window: a grant only (HOLOGRAM_ALLOWED), docs/11-JARVIS-VOICE.md.
        if (isHologramSender(event.sender) && !isHologramAllowed(channel)) {
          throw new Error(`"${channel}" IS NOT AVAILABLE TO THE HOLOGRAM WINDOW — it may switch voice, speech and desktop control, type a command, and record a profile`);
        }
        // The confirmation window: one channel, for its own question only, and nobody else's
        // (docs/07 § Path and execution policy).
        // The board window's frame controls: the board window alone, not any window with the bridge.
        // The end of a turn is reported by the window that acted on it: the board, and nobody else.
        if ((channel === 'turn:report' || channel === 'board:context' || channel === 'schedule:calendar') && event.sender !== boardWindow()?.webContents) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE BOARD WINDOW`);
        }
        // The console window's own frame is the OS's; it has no use for the board's frame controls.
        // An agent's door: the pipe (callAsAgent), never a window. A page claiming to be a session is refused.
        if (channel === 'agent:send' || channel === 'agent:roster' || channel === 'group:read' || channel === 'agent:request') {
          throw new Error(`"${channel}" IS FOR AGENTS, THROUGH skynet-comms`);
        }
        /*
         * THE CONSOLE'S CHANNELS, EVERY ONE, BY WHO THE SENDER IS (docs/07 § The console; review 4, F8).
         * Until 2026-11-30 three of them were held to a window (`openUrl`, `voice`, `showBoard`) and the
         * rest to nobody: from the board window, or a face window, raw keys with Enter went into any
         * embedded session. Now each is held to the windows whose job it is, by one total table
         * (packages/shared/ipc.ts `CONSOLE_CALLERS`): the console window; the board window for what
         * only reads and for the one sentence channel; any other window with the bridge for what only
         * reads. The sender is known by the webContents main itself holds, never by what a page says.
         * A paired device does not come this way (`callAsRemote`, REMOTE_METHODS), nor does an agent.
         */
        const consoleRefused = consoleCallRefusal(channel, isConsoleSender(event.sender) ? 'console' : event.sender === boardWindow()?.webContents ? 'board' : 'other');
        if (consoleRefused) throw new Error(consoleRefused);
        if (isWindowMethod(channel) && event.sender !== boardWindow()?.webContents) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE BOARD WINDOW`);
        }
        // Gesture control of the desktop (docs/13, S5): the board and the JARVIS window, nobody else
        // with the bridge (a face window, a chat window).
        // A typed line is acted on as if it had been spoken: the board and the JARVIS window only
        // (docs/07 § JARVIS Voice), not any window that carries the bridge.
        if (channel === 'voice:typed' && event.sender !== boardWindow()?.webContents && !isHologramSender(event.sender)) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE BOARD WINDOW OR THE JARVIS WINDOW`);
        }
        // The matrix (2026-12-05): it reads what the boards point at and what is in focus. Not a face or chat window's.
        if (channel === 'vault:matrix' && event.sender !== boardWindow()?.webContents && !isHologramSender(event.sender)) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE BOARD WINDOW OR THE JARVIS WINDOW`);
        }
        /*
         * The link (docs/15-LINK.md; docs/07 § The link): the board window and this machine's own LINK
         * window, nobody else with the bridge. The console may read it and bring a window forward.
         * A paired device and an agent do not come this way, and have no `link:*` in their lists.
         */
        if (channel.startsWith('link:') && event.sender !== boardWindow()?.webContents && !isLinkSender(event.sender)
          && !((channel === 'link:status' || channel === 'link:show') && isConsoleSender(event.sender))) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE BOARD WINDOW OR THE LINK WINDOW`);
        }
        if (isGestureOsMethod(channel) && event.sender !== boardWindow()?.webContents && !isHologramSender(event.sender)) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE BOARD WINDOW OR THE JARVIS WINDOW`);
        }
        // The Workbench (docs/14; docs/07 § The Workbench): the layout, a deed and a tick are the JARVIS
        // window's ALONE. Not the board (a sentence goes inside through `hologram:control`), not the
        // console, not a face or chat window, though each carries the same bridge.
        if (isWorkbenchMethod(channel) && !isHologramSender(event.sender)) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE JARVIS WINDOW`);
        }
        const fromConfirm = isConfirmSender(event.sender);
        if (fromConfirm && !isConfirmMethod(channel)) {
          throw new Error(`"${channel}" IS NOT AVAILABLE TO THE CONFIRMATION WINDOW — it may only answer its question`);
        }
        if (isConfirmMethod(channel) && !isConfirmSender(event.sender, String(args[0]))) {
          throw new Error(`"${channel}" MAY ONLY BE CALLED BY THE CONFIRMATION WINDOW THAT ASKED`);
        }
        /*
         * WHAT WAS SAID TO THE WORKBENCH IS MAIN'S TO HAND OVER (docs/07 § The Workbench; 2026-11-30,
         * after a review: any window with the bridge could send `{ op: 'workbench', said }` and the
         * JARVIS window would bind it to a deed). No window's `said` is passed on. A control that
         * carries one is refused, unless it comes from the board window (the one that reads
         * sentences) for the sentence main handed out for the turn now running: then main's OWN
         * reading of that sentence takes its place, once (services/workbench-door.ts).
         */
        if (channel === 'hologram:control') {
          const vouched = vouchWorkbenchControl(args[0], event.sender === boardWindow()?.webContents ? 'board' : 'other');
          if (!vouched.ok) return { ok: false, said: '', error: vouched.error };
          args[0] = vouched.control;
        }
        return await handler(...args);
      } catch (err) {
        // An exception crossing the bridge arrives in the renderer as a rejected promise with a
        // mangled message. Log the real one here where the stack is intact.
        console.error(`[ipc] ${channel} failed:`, err);
        throw err;
      }
    });
  }
  console.log(`[ipc] registered ${CHANNELS.length} allowlisted channels`);
  // fork G: the dictation hotkey (Ctrl+Alt+D). Reported in dictate:status if it cannot be taken.
  initDictate();
}
