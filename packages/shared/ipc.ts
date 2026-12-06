/**
 * The IPC contract. One file, both sides.
 *
 * docs/07-SECURITY.md: "All IPC channels explicitly allowlisted and typed; no
 * ipcRenderer.invoke(arbitraryChannel) pass-through." CHANNELS below is that allowlist. The
 * preload iterates it to build window.skynet, and main refuses to register a handler for
 * anything not in it, so adding a channel is a deliberate edit to this file and nothing else.
 *
 * Note what is NOT here and never will be: a settings writer. docs/07 says settings, allowlists
 * and elevation policy are user-only. If there were a `settings:write` channel, the rules that
 * decide what an agent may touch would themselves be agent-writable.
 */

import type { CommandRequest, CommandResult, HistoryStatus } from './commands.js';
import type { ControlEvent } from './gesture-control.js';
import type { Analysis } from './gesture-analysis.js';
import type {
  FrameCount,
  GestureLibrary,
  HandMode,
  LibraryHealth,
  SampleVariant,
  SampleVerdict,
  SaveGestureInput
} from './gesture-library.js';
import type { CalibrationProfile } from './calibration.js';
import type { GestureStatus, VisionReport } from './vision.js';
import type { VoiceCapture, VoiceHeard, VoiceListen, VoiceMicState, VoiceStatus, VoiceWake } from './voice.js';
import type { TurnReport, TurnState } from './turn.js';
import type { BoardContext } from './board-context.js';
import type { ConverseTurn } from './converse.js';
import type { AgentStatus, ConsoleAgent } from './agent-state.js';
import type { ConsoleOp } from './console-voice.js';
import type {
  AccessRequest, AgentCandidate, AgentPrefs, FolderChange, FolderListing, CiSummary, ConsoleEnv, ConsoleGroup, ConsolePrefs, FeedEntry, GroupPost, LoadoutView, UploadChunk
} from './console.js';
import type { FieldControl } from './node-fields.js';
import type { TargetInfo } from './targets.js';
import type { Board, BoardNode, Footprint, LaunchMode, NodeKind, Phantom } from './types.js';
import type { PhantomProposal } from './phantoms.js';
import type { UsageRoute, UsageSummary } from './usage.js';
import type { MailSide, MailboxMessage } from './mailbox.js';
import type { PromptFileInfo, PromptSendRequest, PromptSendResult } from './prompt.js';
import type { HardwareSnapshot } from './hardware.js';
import type { FableStatus } from './model-availability.js';
import type { ExplorerListing } from './explorer.js';
import type { BoardClipboard } from './clipboard.js';
import type { RemoteStatusView } from './remote.js';
import type { TaskStatusView } from './schedule.js';
import type { FinanceStatus } from './finance.js';
import type { CalendarStatus } from './schedule-calendar.js';
import type { AutostartState } from './boot.js';
import type { UpdateStatus } from './update.js';
import type { AwayLogEvent, AwayStatus } from './away.js';
import type { AwayMode } from './presence.js';
import type { AvatarMood, AvatarPayload } from './avatar.js';
import type { HologramSize, HologramStatus } from './hologram.js';
import type { WorkbenchRequest } from './workbench-layout.js';
import type { WorkbenchHandSample } from './workbench-hands.js';
import type { WorldSnapshot } from './workbench-slots.js';
import type { DeedBy, DeedResult, WorkbenchDeed } from './workbench-deeds.js';
import type { WindowTickKind } from './workbench-ticks.js';
import type { SinceReport } from './workbench-since.js';
import type { AgentsReport } from './workbench-agents.js';
import type { GlobeRelations } from './workbench-islands.js';
import type { ProfileRecordRequest, ProfileRecordResult, SpeechBackend, SpeechRequest, SpeechState, SpeechStatus, VoiceProfile, VoiceProfileSummary } from './speech.js';
import type { AppEntry, DesktopPlan, DesktopResult, DesktopState, DesktopStatus, DesktopWindow } from './desktop.js';
import type { DictateTargetRequest, DictateTargetResult, HologramSplitRequest, HologramSplitResult } from './desktop.js';
import type { DictateStatus } from './dictate.js';
// fork H (2026-09-26): TRAIN ACTION recordings and saved actions.
import type { ActionRecording, RecordStatus, SavedAction } from './actions.js';
// F1 (2026-09-26): the hologram's levels, scene and voice-driven controls.
import type { AudioLevels } from './speech-levels.js';
import type { HoloScene } from './holo-scene.js';
import type { HologramControl } from './hologram-control.js';
import type { UiScaleSetting } from './ui-scale.js';
// docs/13: gesture control of the desktop. One status, six requests, all user-only.
import type { GestureOsReply, GestureOsStatus } from './gesture-os-status.js';
import type { VaultGraphResult } from './vault-graph.js';
import type { VaultLinksApplyResult, VaultLinksPlanResult, VaultLinksUndoResult } from './vault-links.js';
import type { MatrixAsk, MatrixResult } from './matrix-focus.js';
import type { LinkStatusView, LinkView } from './link.js';

/** What a board file's load attempt produced. A failure is data, not an exception. */
export type BoardLoad =
  | { ok: true; board: Board; file: string }
  | { ok: false; file: string; error: string; problems?: string[] };

export interface DisplayInfo {
  /** The OS scale factor, e.g. 1, 1.25, 1.5. */
  scaleFactor: number;
  /** The zoom factor applied to cancel it, so 1 CSS px == 1 device px. */
  appliedZoomFactor: number;
  workArea: { width: number; height: number };
  /**
   * William's chrome scale choice (settings.json `uiScale`): `auto` follows `scaleFactor`, a number
   * overrides it. Here rather than in `settings:read` because this channel is answered by the device
   * itself on a remote page (remote/shim.ts), so a phone never inherits the desktop's choice.
   * Optional: a main process that predates it leaves it out, which means `auto`.
   */
  uiScale?: UiScaleSetting;
}

/** The board window's frame: maximised or not, and where it is. `window:state` and `window:changed`. */
export interface WindowSnapshot {
  maximized: boolean;
  /** The window's bounds in screen DIPs, whole numbers. */
  bounds: { x: number; y: number; width: number; height: number };
}

/** A request for a native file/folder picker. */
export interface PickRequest {
  control: FieldControl;
  /** The field's current value, so the dialog can open somewhere useful. */
  current?: string;
  title?: string;
  filters?: readonly { name: string; extensions: string[] }[];
}

export interface PickResult {
  cancelled: boolean;
  /** The chosen value, already normalised for board JSON (forward slashes). */
  value: string | null;
  /** Set when the picker adjusted what was chosen, e.g. generalising a file to a glob. */
  note?: string;
  error?: string;
}

/** What the renderer needs to draw a node's live state and its inspector. */
export interface NodeStatus {
  nodeId: string;
  target: TargetInfo;
}

export interface OpenTargetResult {
  ok: boolean;
  action: string;
  target: TargetInfo;
  error?: string;
}

/**
 * A node's face image, downsampled and dithered onto the room's six palette colours.
 * See src/main/services/mosaic.ts.
 */
export type MosaicResult =
  | { ok: true; dataUrl: string; width: number; height: number; source: string; cached: boolean; animation?: MosaicAnimation }
  | { ok: false; error: string };

/**
 * An animated GIF, every kept frame already composited and dithered onto the room's palette at the
 * same size as `dataUrl` (which is frame 0). The board steps through them by their own delays.
 * Absent for every still image, and for a GIF with one frame or `imageAnimate: false`.
 */
export interface MosaicAnimation {
  frames: string[];
  /** Milliseconds per frame, already clamped (packages/shared/gif.ts). */
  delays: number[];
  /** Frames were dropped to stay inside the caps; `note` says how many and why. */
  truncated: boolean;
  note: string | null;
  /** RGBA bytes across the kept frames, for the inspector and the log. */
  decodedBytes: number;
}

/** A live (or just-ended) Claude Code session. */
export interface SessionInfo {
  id: string;
  boardId: string;
  nodeId: string;
  nodeName: string;
  designator: string | null;
  mode: LaunchMode;
  cwd: string;
  /** The Claude Code conversation id. This is what makes a chip reopen ITS conversation. */
  claudeSessionId: string | null;
  pid: number | null;
  startedAt: string;
  /**
   * `starting` is the window between asking for a terminal and that terminal proving it exists.
   * It is a real state, not a nicety: an elevated launch sits here on a UAC prompt, and the old
   * code's habit of jumping straight to `running` is how a launch that never happened got
   * reported as one. See src/main/services/terminal.ts.
   */
  state: 'starting' | 'running' | 'exited' | 'error';
  /** True when this launch continued an existing conversation rather than starting one. */
  resumed: boolean;
  exitCode?: number | null;
  error?: string;
}

/** A plain terminal opened on a node's directory — no agent, no conversation, no session row. */
export interface TerminalOpenResult {
  ok: boolean;
  /** The shell's pid, proved by the staged script reporting in. Null when the launch failed. */
  pid: number | null;
  /** Always returned. When a launch fails, this is the file to run by hand to find out why. */
  scriptFile: string;
  elevated: boolean;
  cwd: string;
  error?: string;
}

export type SessionStartResult =
  | { ok: true; session: SessionInfo; focused: boolean; note?: string }
  | { ok: false; error: string };

/** A long-running local service started from a `service.process` node. */
export interface ServiceInfo {
  id: string;
  boardId: string;
  nodeId: string;
  nodeName: string;
  command: string;
  cwd: string;
  port: number | null;
  pid: number | null;
  startedAt: string;
  state: 'running' | 'exited' | 'failed';
  exitCode?: number | null;
  error?: string;
}

/** A resolved build output, and whether it is behind the source that produces it. */
export interface ArtifactInfo {
  nodeId: string;
  target: TargetInfo;
  /** Just the filename, e.g. `thestalker-0.1.0.jar`. */
  fileName: string | null;
  /** Captured by the node's versionPattern, e.g. `0.1.0`. */
  version: string | null;
  /**
   * 'stale' when the producing repo has committed since this file was built, 'fresh' when it has
   * not, 'unknown' when there is no producer edge or no repo to ask. Never guessed.
   */
  stale: 'fresh' | 'stale' | 'unknown';
  producerId: string | null;
  lastCommit: string | null;
}

/** What a dropped file or folder should become. A suggestion — the wizard still shows it. */
export interface IngestSuggestion {
  path: string;
  kind: NodeKind;
  name: string;
  suggestedId: string;
  fields: Partial<BoardNode>;
  footprint: Footprint;
  /** Why this kind was chosen, in one sentence, shown in the wizard. */
  reason: string;
}

export interface AppSettingsView {
  devRoots: string[];
  reducedMotion: boolean;
  streamMode: boolean;
  confirmAllLaunches: boolean;
  plan: string | null;
  tokenBudget: number | null;
}

/**
 * Every channel, its argument, and its result. Adding an entry here is the only way to add IPC.
 */
export interface SkynetApi {
  // --- read ---
  'board:load': (boardId: string) => BoardLoad;
  /** Descend into a room: resolve a drive.room's `boardFile` and load what it points at. */
  'board:loadRoom': (boardFile: string) => BoardLoad;
  'board:list': () => string[];
  /**
   * The board window tells main what is on screen (2026-09-27): the room, its path, the selection,
   * the nodes, the root board's rooms. Main holds the last one for the conversation's BOARD block
   * (services/converse.ts). Read-only in both directions; nothing is written. User-only, and the
   * board window alone may send it (registerIpc checks the sender).
   */
  'board:context': (ctx: BoardContext) => { ok: boolean };
  'display:info': () => DisplayInfo;
  'app:version': () => { app: string; electron: string; chrome: string; node: string };
  /**
   * Program updates (src/main/services/updater.ts, docs/09-RELEASE.md). `update:status` is read-only.
   * `update:check` and `update:install` are USER ONLY, in neither AGENT_METHODS nor REMOTE_METHODS:
   * installing restarts the app, which ends sessions nobody asked an agent about, and a phone must
   * not be able to restart the desktop it is reaching.
   */
  'update:status': () => UpdateStatus;
  'update:check': () => UpdateStatus;
  'update:install': () => { ok: boolean; error?: string };
  /**
   * "Start SkynetOS with Windows": a per-user Run value plus a generated login script. USER ONLY,
   * both. Neither is in AGENT_METHODS: an agent can never make SkynetOS start itself (docs/07).
   */
  'app:autostart': () => AutostartState;
  'app:setAutostart': (on: boolean) => AutostartState & { ok: boolean; error?: string };
  'settings:read': () => AppSettingsView;
  /**
   * Set the plan and/or an exact token budget. The ONLY settings write there is.
   *
   * docs/07 keeps settings user-only so the rules deciding what an agent may touch are not
   * agent-writable. These two grant no access, allow no path and elevate nothing — they scale a
   * meter — so they are the one thing worth a control instead of a JSON edit. Everything that
   * does grant something is still file-only. See setUsagePlan in services/settings.ts.
   */
  'settings:setPlan': (plan: string | null, tokenBudget: number | null) =>
    { ok: boolean; error?: string };
  /**
   * Append this week's /usage readings to the weekly pools: `all` (every model) and/or `top`
   * (Fable), percentages, stamped now. USER ONLY, like `settings:setPlan` and for the same reason:
   * it scales two bars and grants nothing. In neither AGENT_METHODS nor REMOTE_METHODS. See
   * addWeeklyReadings in services/settings.ts.
   */
  'settings:addUsageReadings': (readings: { all?: number | null; top?: number | null }) =>
    { ok: boolean; error?: string };
  /**
   * The chrome's scale: `auto` (the OS scale factor) or 1, 2 or 3 (2026-09-27, William: "a lot of
   * the buttons and UI elements are squashed"). USER ONLY, in neither AGENT_METHODS nor
   * REMOTE_METHODS. Like `settings:setPlan` it grants nothing and allows no path; it sizes the
   * chrome. It writes `uiScale` and nothing else, clamped (packages/shared/ui-scale.ts).
   */
  'settings:setUiScale': (scale: UiScaleSetting) => { ok: boolean; uiScale: UiScaleSetting; error?: string };

  /*
   * The board window's own frame (2026-09-27): maximise or restore, minimise, and where it is.
   * BOARD WINDOW ONLY (WINDOW_METHODS below): in neither AGENT_METHODS nor REMOTE_METHODS, and
   * refused from every other window by `registerIpc`. An agent that could minimise the board could
   * hide what it is doing; a phone has no business resizing a desktop it is not in front of.
   */
  /** Toggle maximised and restored. Answers with the state it left the window in. */
  'window:maximize': () => { maximized: boolean };
  'window:minimize': () => { ok: boolean };
  'window:state': () => WindowSnapshot;

  // --- target resolution: "does this point at something real?" ---
  'target:resolveNode': (boardId: string, nodeId: string) => NodeStatus;
  'target:resolveBoard': (boardId: string) => NodeStatus[];
  /** Verify a value the user is typing, before it is committed. The node wizard's gate. */
  'target:verify': (control: FieldControl, value: string, context?: Partial<BoardNode>) => TargetInfo;

  // --- the picker interface ---
  'pick:target': (request: PickRequest) => PickResult;

  // --- node images: the wallpaper that fills the footprint, and the logo centred on it ---
  'mosaic:forNode': (boardId: string, nodeId: string, slot?: 'face' | 'logo') => MosaicResult;
  /** The room's tiled background (Board.look.tileImage), square-checked and dithered like a backdrop. */
  'mosaic:boardTile': (boardId: string) => MosaicResult;

  /**
   * Real Claude usage, read off this machine's own conversation files.
   *
   * Drives the meter in the top-left corner and the couriers that carry packets across the board.
   * See packages/shared/usage.ts for what is measured and what is deliberately left null.
   */
  'usage:summary': () => UsageSummary;
  /**
   * The same usage, attributed to the nodes of one board.
   *
   * A room drive stands in for everything inside it, so the root board shows where the week
   * actually went without descending. Drives the couriers.
   */
  'usage:routes': (boardId: string) => UsageRoute[];

  /**
   * The machine itself, read live: CPU, GPU, memory, drives, whatever temperatures are readable,
   * and a list of what could not be read and why. Drives the system monitor that a `monitor.system`
   * node opens. Cached and rate-limited in main, and nothing is read unless someone asks. See
   * packages/shared/hardware.ts.
   */
  'hardware:snapshot': (options?: { light?: boolean }) => HardwareSnapshot;

  /**
   * Is Fable available, when does it come back, and which model does a new session get? Read from
   * the transcripts' own refusal records. See packages/shared/model-availability.ts.
   */
  'models:status': () => FableStatus;
  /**
   * Set (or clear, with null) when Fable comes back, for a refusal whose restart time the CLI did
   * not write down. User-only: an agent may not move the restart to keep itself on a model.
   */
  'models:setFableReset': (iso: string | null) => { ok: boolean; error?: string };

  /**
   * Away (sleep) mode. USER ONLY, all four, none in AGENT_METHODS: an agent must not be able to put
   * the app to sleep and so hand itself the autonomous loop, or change the level that loop runs at.
   * See src/main/services/presence.ts and packages/shared/away.ts.
   */
  'away:status': () => AwayStatus;
  'away:sleepNow': () => { ok: boolean; error?: string };
  'away:wake': () => AwayStatus;
  /** Mode (every level but `work`, which is settings.json only), minutes and model. */
  'away:setMode': (patch: { mode?: AwayMode; afterMinutes?: number; model?: string }) => { ok: boolean; error?: string };

  /**
   * The prompt node: a quick-chat box on the board that sends to the Face. See
   * packages/shared/prompt.ts and src/main/services/prompt-send.ts.
   *
   * USER ONLY, all three. None is in AGENT_METHODS: `prompt:send` types into William's own
   * claude.ai conversation, and `prompt:pickFiles` raises a native dialog. The renderer sends
   * PATHS; main reads the bytes itself.
   */
  'prompt:pickFiles': () => { paths: string[] };
  'prompt:describeFiles': (paths: string[]) => PromptFileInfo[];
  'prompt:send': (request: PromptSendRequest) => PromptSendResult;
  /**
   * A PROMPT → NODE box's send: open a FRESH JARVIS Prime terminal whose task is to build the node
   * William described. USER ONLY, like the rest of `prompt:*`: an agent must not be able to open a
   * Prime terminal on the desktop by typing into a box. See packages/shared/node-build.ts.
   */
  'prompt:build': (request: PromptSendRequest) => PromptSendResult;

  /**
   * The JARVIS mailbox — how the Face and the Hands talk to each other.
   *
   * The Face cannot see this disk, so SkynetOS is the wire: it writes what the Face said into
   * `codex/mailbox/to-hands/`, and hands back what the Hands wrote for the clipboard. Unread
   * to-hands mail is folded into the next session briefing, so nobody has to remember to look.
   * See src/main/services/mailbox.ts.
   */
  'mailbox:list': (side: MailSide) => MailboxMessage[];
  'mailbox:send': (side: MailSide, message: { from: string; subject: string; body: string }) =>
    { ok: boolean; file?: string; error?: string };
  'mailbox:archive': (side: MailSide, file: string) => { ok: boolean; error?: string };

  // --- artifacts ---
  'artifact:resolve': (boardId: string, nodeId: string) => ArtifactInfo;
  'artifact:resolveBoard': (boardId: string) => ArtifactInfo[];

  /**
   * Hand a real file drag to the OS. Called from the artifact badge's `dragstart`, and ONLY from
   * there — once this returns Windows owns the gesture. See services/drag-out.ts.
   */
  'drag:startFile': (boardId: string, nodeId: string) => { ok: boolean; file?: string; error?: string };

  /**
   * The file explorer node: a retro browser over one real folder. See packages/shared/explorer.ts.
   *
   * `explorer:list` reads one folder under the node's root — `rel` is relative to it, null for the
   * resting folder — and refuses anything that resolves outside the root, junctions included. It
   * never writes. `explorer:open` opens (or reveals) an entry with its default app; a file that runs
   * code is confirmed every time. `explorer:drag` hands one file to the OS as a drag-out.
   */
  'explorer:list': (boardId: string, nodeId: string, rel: string | null) => ExplorerListing;
  'explorer:open': (boardId: string, nodeId: string, rel: string, mode?: 'open' | 'reveal' | 'notepadpp' | 'obsidian') =>
    { ok: boolean; action?: string; error?: string };
  'explorer:drag': (boardId: string, nodeId: string, rel: string) => { ok: boolean; file?: string; error?: string };

  // --- drop-in ingestion ---
  'ingest:classify': (paths: string[]) => IngestSuggestion[];
  'ingest:create': (boardId: string, suggestion: IngestSuggestion, pos: { x: number; y: number }) => { ok: boolean; nodeId?: string; error?: string };

  // --- watchers ---
  'watch:board': (boardId: string) => { watched: number; polled: number; waiting: number };

  /**
   * Put a new node of `kind` on the board, near `pos`.
   *
   * The other half of drop-in ingestion: a `group.zone` bracket or a `note.silk` heading has no
   * file to drag, so without this the sorting furniture on a board could only be added by
   * hand-editing JSON. Created unbound and provisional — see services/node-factory.ts.
   */
  'node:add': (
    boardId: string,
    kind: NodeKind,
    pos: { x: number; y: number },
    /**
     * Fields to set on the new node. Only a small allowlist is honoured — see the handler — so
     * this cannot become a way to write arbitrary board JSON from the renderer.
     */
    fields?: Partial<BoardNode>
  ) => { ok: boolean; nodeId?: string; error?: string };

  /**
   * Paste copied nodes (and the traces between them) with the cluster's top-left at `anchor`, as
   * one `node.createMany`. USER ONLY: agents have node_create, and a paste is William's gesture.
   */
  'node:paste': (
    boardId: string,
    clip: BoardClipboard,
    anchor: { x: number; y: number }
  ) => { ok: boolean; nodeIds?: string[]; error?: string };

  /**
   * "Summon JARVIS" on a node: a fresh JARVIS Prime session whose task is that node and William's
   * directive. USER ONLY: an agent must not be able to open terminals on the desktop by summoning.
   */
  'jarvis:summon': (boardId: string, nodeId: string, directive: string) => SessionStartResult;

  /**
   * The JARVIS avatar's frames (assets/avatar/<name>, default jarvis), as data URLs, validated.
   * Read-only. The face windows and the board both draw from it.
   */
  'avatar:frames': (name?: string) => AvatarPayload;
  /** Whether face windows are on, how many are open, and where the frames go. */
  'avatar:status': () => { enabled: boolean; faces: number; folder: string };
  /**
   * The face windows' global switch. USER ONLY, not in AGENT_METHODS: it opens windows on William's
   * desktop, and only he decides whether JARVIS has a face there.
   */
  'avatar:setEnabled': (on: boolean) => { ok: boolean; enabled: boolean; error?: string };
  /**
   * PREVIEW FACE: a free-standing face window alternating talking and idle, to see the frames
   * without a session. A second call closes it. USER ONLY: an agent has no reason to pop windows.
   */
  'avatar:preview': () => { ok: boolean; open: boolean };
  /**
   * The nodes on the room in view that show the ANIMATED face as their logo. Main watches exactly
   * those (services/avatar-mood.ts) and pushes `avatar:nodeMood` when one starts or stops talking.
   * An empty list stops the watching. Answers with the moods known now.
   */
  'avatar:watchNodes': (boardId: string, nodeIds: string[]) => { ok: boolean; moods: Record<string, AvatarMood> };

  /** A scheduled task's next run, last result and what it does. See services/scheduler.ts. */
  'task:status': (boardId: string, nodeId: string) => TaskStatusView;
  /**
   * Run a scheduled task now, exactly as its schedule would. USER ONLY: a scheduled `agent.run`
   * opens a Prime terminal on the desktop, and only William's click may do that on demand.
   */
  'task:runNow': (boardId: string, nodeId: string) => { ok: boolean; message: string };
  /**
   * The finance report (private/finance/report.json, written by `npm run finance:report`), or why
   * there is none. Board window only: not in AGENT_METHODS or REMOTE_METHODS. It carries balances.
   */
  'finance:status': () => FinanceStatus;
  /**
   * The merged calendar (schedule/calendar.json, written by services/schedule-feed.ts and by
   * `npm run schedule:week`), or why there is none. Drives every `panel.calendar` face and its
   * inspector block. BOARD WINDOW ONLY: `registerIpc` checks the sender, and it is in neither
   * AGENT_METHODS nor REMOTE_METHODS (test/schedule-calendar-contract.test.ts). It carries
   * William's week, and the file is gitignored for the same reason.
   */
  'schedule:calendar': () => CalendarStatus;

  // --- act ---
  'node:open': (boardId: string, nodeId: string) => OpenTargetResult;
  /**
   * How many times each node has been opened by William through SkynetOS, keyed `boardId/nodeId`. Read by the
   * MATRIX, where a file floats higher the more it is visited. Board and desktop only: in neither allowlist.
   */
  'node:visits': () => Record<string, number>;

  // --- real sessions: the point of the whole board ---
  /** Launch or focus the Claude Code session for an agent.code node. */
  /**
   * Launch (or focus) an agent.code session.
   *
   * `fresh` is what separates the chip's two buttons: without it a click resumes the node's own
   * conversation, or focuses the session already running for it. With it, the stored conversation
   * id is ignored, a new one is minted, and the node's initial prompt is sent again.
   */
  /**
   * Start a Claude Code session on an agent node.
   *
   * `prompt` is a task the session opens already holding — it is appended to the briefing and
   * staged to a file, never put on a command line. It is how JARVIS Prime opens a terminal in the
   * right repo with the right job already in front of it.
   */
  'session:start': (
    boardId: string,
    nodeId: string,
    options?: { fresh?: boolean; prompt?: string }
  ) => SessionStartResult;
  'session:stop': (sessionId: string) => { ok: boolean; error?: string };
  'session:list': () => SessionInfo[];
  /** The resume command for this node, so it can be copied and run by hand. */
  'session:resumeCommand': (boardId: string, nodeId: string) => string | null;

  /*
   * The console (docs/12-CONSOLE.md): every agent on every board as a tab, each running in a
   * terminal SkynetOS owns. These are the channels its window, and a paired device, drive it with.
   */
  /** Every `agent.code` node on every board, with whether its directory resolves here. */
  'console:roster': () => ConsoleAgent[];
  /** What each embedded session is doing: working, needs you, done, stuck, closed. */
  'console:status': () => AgentStatus[];
  /**
   * Start this agent embedded, or, with `prompt` and a session already running, send it the task.
   * Always embedded, whatever the node's `launch` says: that field is how the BOARD opens it.
   */
  'console:start': (
    boardId: string,
    nodeId: string,
    options?: { fresh?: boolean; prompt?: string }
  ) => SessionStartResult;
  /** A session's recent terminal output, to draw a tab that opened after it was printed. */
  'console:buffer': (sessionId: string) => { data: string; cols: number; rows: number } | null;
  /** Raw keys into a session's terminal, exactly as a keyboard would send them. */
  'console:write': (sessionId: string, data: string) => { ok: boolean; error?: string };
  /** A whole prompt: pasted as one block and submitted. */
  'console:send': (sessionId: string, text: string) => { ok: boolean; error?: string };
  'console:resize': (sessionId: string, cols: number, rows: number) => { ok: boolean };
  /** William looked at this tab: its DONE or NEEDS YOU is no longer unread. */
  'console:seen': (sessionId: string) => { ok: boolean };
  /** Show the board window (it is no longer what opens at launch). The desktop only. */
  'console:showBoard': () => { ok: boolean };
  /**
   * A spoken console command (packages/shared/console-voice.ts), carried out, with the line JARVIS
   * says back. User-only: the board window, which is where a sentence becomes an intent.
   */
  'console:voice': (op: ConsoleOp) => { ok: boolean; say: string };

  /* The console's second slice (packages/shared/console.ts; docs/12). */
  /** Whether SkynetOS is elevated, the machine's name, and whether `gh` is there for the queue. */
  'console:env': () => ConsoleEnv;
  /** The main agent, each agent's model, effort and loadout switches, and the group chats. */
  'console:prefs': () => ConsolePrefs;
  /** Choose a model, an effort or a loadout switch for one agent. `live` when the running session was changed too. */
  'console:choose': (boardId: string, nodeId: string, patch: Partial<AgentPrefs>) => { ok: boolean; error?: string; live: boolean };
  /** Make this agent the main one: the conversation drawn above the rest. */
  'console:setMain': (boardId: string, nodeId: string) => { ok: boolean; error?: string };
  /** A session's conversation as the hooks told it: prompts, tools, each turn's final message. */
  'console:feed': (sessionId: string) => FeedEntry[];
  /** One agent's open pull requests and recent workflow runs, read with `gh`. Read-only. */
  'console:ci': (boardId: string, nodeId: string, force?: boolean) => CiSummary;
  /**
   * The notes of the Obsidian vault an agent's folder is in, their links, where each sits in the dot
   * matrix, and how often each was opened or read. Null when the agent is not in a vault. Read-only:
   * nothing in the vault is written (packages/shared/vault-graph.ts, src/main/services/vault-graph.ts).
   */
  'console:vault': (boardId: string, nodeId: string, force?: boolean) => VaultGraphResult;
  /** One piece of a file being attached. Answers with the saved path after the last piece. */
  'console:upload': (chunk: UploadChunk) => { ok: boolean; path?: string; error?: string };
  'console:groupSave': (group: Partial<ConsoleGroup>) => { ok: boolean; error?: string; group?: ConsoleGroup };
  /** Remove a group from the console. Its posts stay on disk. */
  'console:groupRemove': (groupId: string) => { ok: boolean; error?: string };
  /** William posts to a group: every member gets it, and each one's reply is posted back. */
  'console:groupPost': (groupId: string, text: string) => { ok: boolean; error?: string; delivered: number };
  'console:groupFeed': (groupId: string) => GroupPost[];
  /** Folders under a dev root that are not an agent's yet. */
  'console:candidates': () => AgentCandidate[];
  /** Put a new `agent.code` node for this folder on the root board (undoable there). */
  'console:addAgent': (path: string) => { ok: boolean; error?: string; boardId?: string; nodeId?: string };
  /** The kit as this agent sees it: every item, whether it is on, whether its files exist. */
  'console:loadout': (boardId: string, nodeId: string) => LoadoutView;
  /**
   * Where this agent works ON THIS MACHINE, and the extra folders it may use here. Never written to
   * the board. `restart` when a running session has to be restarted to move.
   */
  'console:setFolders': (boardId: string, nodeId: string, change: FolderChange) => { ok: boolean; error?: string; restart: boolean };
  /** Close this agent's session and open it again on the same conversation: how a new folder, model or kit takes effect. */
  'console:restart': (boardId: string, nodeId: string) => { ok: boolean; error?: string };
  /** One level of the folder picker, under the dev roots and the user profile. */
  'console:browse': (path: string | null) => FolderListing;
  /** What agents have asked William for and he has not answered. */
  'console:requests': () => AccessRequest[];
  /** Grant or decline one. Granting a folder adds it; the agent is told the answer either way. */
  'console:answerRequest': (id: string, grant: boolean, note?: string) => { ok: boolean; error?: string };
  /** Open a github.com page in the PC's browser. The desktop only; a device follows the link itself. */
  'console:openUrl': (url: string) => { ok: boolean; error?: string };
  /**
   * JARVIS Voice's spoken conversation, read-only: the last `limit` turns of conversation.jsonl
   * (default 80, at most 200), oldest first. The console window only; never a device's or an agent's
   * (docs/07 § JARVIS Voice). New turns arrive as the `console:jarvis` event.
   */
  'console:jarvis': (limit?: number) => ConverseTurn[];
  /**
   * Linking an agent's vault's notes to each other (packages/shared/vault-links.ts,
   * src/main/services/vault-links.ts). PLAN is a dry run that writes nothing in the vault; APPLY asks
   * in the themed window, then writes the previewed run into the notes still exactly as previewed,
   * keeping each original; UNDO asks, then puts back the vault's last run where nothing changed
   * since. By (boardId, nodeId), never a path. The console window only: never a device, never an
   * agent (docs/07).
   */
  'console:vaultLinksPlan': (boardId: string, nodeId: string) => VaultLinksPlanResult;
  'console:vaultLinksApply': (boardId: string, nodeId: string, runId: string) => VaultLinksApplyResult;
  'console:vaultLinksUndo': (boardId: string, nodeId: string) => VaultLinksUndoResult;

  /* Agent to agent (tools/skynet-comms-mcp.mjs → callAsAgent). Never the renderer's, never a device's. */
  /** One agent messages another: labelled as an agent's, 3 an hour per recipient (docs/07). */
  'agent:send': (to: string, message: string, fromSession: string) => { ok: boolean; error?: string; note?: string };
  'agent:roster': (fromSession: string) => { name: string; folder: string | null; state: string; you: boolean }[];
  /** The recent posts of the groups the calling agent is in. */
  'group:read': (fromSession: string) => { group: string; posts: { from: string; text: string; at: string }[] }[];
  /** An agent says what it lacks: a folder, a connector, a permission. Grants nothing by itself. */
  'agent:request': (kind: string, what: string, why: string, fromSession: string) => { ok: boolean; error?: string; note?: string };

  /**
   * Open a plain terminal on this node's directory — no agent, no conversation.
   *
   * The thing every repo node was missing: `openWith: 'terminal'` used to answer "TERMINAL LAUNCH
   * ARRIVES AT M3" and nothing else on the board could put you in a shell. `elevated` is the
   * admin variant and raises a UAC prompt, which is confirmed in main like every other elevation.
   */
  'terminal:open': (boardId: string, nodeId: string, options?: { elevated?: boolean }) => TerminalOpenResult;

  // --- service.process ---
  'service:start': (boardId: string, nodeId: string) => { ok: boolean; error?: string; info?: ServiceInfo };
  'service:stop': (boardId: string, nodeId: string) => { ok: boolean; error?: string };
  'service:list': () => ServiceInfo[];
  'service:tail': (boardId: string, nodeId: string) => string[];

  /**
   * Recommended nodes — phantoms. See packages/shared/phantoms.ts.
   *
   * `phantom:list` and `phantom:propose` are open to agents: sketching a suggestion is the whole
   * point, and the cap of four per board is enforced by the bus, not by the agent's manners.
   * `phantom:approve` and `phantom:dismiss` are the tick and the cross on the board and are
   * USER ONLY. An agent withdraws its own suggestion through `command:apply` (`phantom.dismiss`),
   * where the bus checks that it is its own.
   */
  'phantom:list': (boardId: string) => Phantom[];
  'phantom:propose': (boardId: string, proposal: PhantomProposal) => { ok: boolean; phantomId?: string; error?: string };
  'phantom:approve': (boardId: string, phantomId: string) => { ok: boolean; nodeId?: string; error?: string };
  'phantom:dismiss': (boardId: string, phantomId: string) => { ok: boolean; error?: string };

  // --- mutate: one bus, one history, user and agent alike ---
  'command:apply': (request: CommandRequest) => CommandResult;
  'command:undo': () => CommandResult;
  'command:redo': () => CommandResult;
  'command:history': () => HistoryStatus;
  /** Ask the user to approve a destructive command. Returns true only if they said yes. */
  'command:confirmDestructive': (summary: string, detail: string) => boolean;

  /*
   * --- remote: SkynetOS from another device (docs/08). ALL DESKTOP-ONLY. None of these is in
   * AGENT_METHODS or REMOTE_METHODS: an agent cannot open the door, and a paired phone cannot pair
   * another device, widen the rules or turn remote off.
   */
  /** The REMOTE panel in one read: listening, devices, pairing code, Tailscale. */
  'remote:status': () => RemoteStatusView;
  /** Start or stop the remote server. Persisted (`remoteEnabled`); off by default. */
  'remote:setEnabled': (on: boolean) => RemoteStatusView & { ok: boolean };
  /** A fresh one-time pairing code (5 minutes), and the URLs a device can open. */
  'remote:pairCode': () => { ok: boolean; code?: string; expiresAt?: number; urls?: string[]; error?: string };
  /** Forget a paired device: its token stops working at once. */
  'remote:revoke': (deviceId: string) => { ok: boolean; error?: string };
  /**
   * Run `tailscale serve --bg --https=443 http://127.0.0.1:<port>`, after a native confirmation that
   * says what it changes. It edits William's tailnet configuration, so it never runs unasked.
   */
  'remote:tailscaleServe': () => { ok: boolean; output?: string; error?: string };

  /*
   * --- the link: two machines, one SkynetOS (docs/15-LINK.md). ALL DESKTOP-ONLY, like `remote:*`:
   * in neither AGENT_METHODS nor REMOTE_METHODS. No agent and no paired device can make a machine a
   * satellite, point one at another address, pair or unpair it, or start work on the other machine.
   */
  /** The LINK panel in one read: this machine's role, the other machine, the runner, recent jobs. */
  'link:status': () => LinkStatusView;
  /** The three settings (`link` in settings.json): role, the PC's tailnet address, the runner keepalive. */
  'link:set': (patch: { role?: 'solo' | 'satellite'; primaryUrl?: string; wslRunner?: boolean }) => LinkStatusView & { ok: boolean; error?: string };
  /** The laptop: trade the one-time code from the PC's REMOTE panel for this machine's token, as a satellite. */
  'link:pair': (code: string) => { ok: boolean; error?: string };
  /** The laptop: forget the pairing on this side. */
  'link:unpair': () => { ok: boolean };
  /** The PC: the repo's test suite, cut between the two machines by what each has free. */
  'link:runTests': () => { ok: boolean; message: string };
  /** The laptop: bring a window forward. `pc` is the PC's console in its window here; `local` is this laptop's own console. */
  'link:show': (which: 'pc' | 'local') => { ok: boolean; error?: string };

  /*
   * --- vision: the cameras, for manual (gesture) control. ALL DESKTOP-ONLY.
   *
   * None of these is in AGENT_METHODS or REMOTE_METHODS, and the reasoning is stronger than for
   * most: an agent that could call `gesture:setEnabled` could switch on the cameras in William's
   * room, and a paired phone could do it while he is not in it. The cameras are opened by his own
   * switch or his own voice, on this machine, and by nothing else.
   */
  /** Manual control's whole state in one read: phase, cameras, why it cannot start. */
  'gesture:status': () => GestureStatus;
  /** Switch manual control on or off. Persisted (`gesture.enabled`); off by default. */
  'gesture:setEnabled': (on: boolean) => GestureStatus;
  /**
   * The vision page reporting in. Main accepts these from the vision window ONLY — it checks the
   * sender — so the board page cannot forge a gesture, and neither can anything else.
   */
  'vision:report': (report: VisionReport) => { ok: boolean };
  'vision:events': (events: ControlEvent[]) => { ok: boolean };

  /*
   * The gesture catalogue and the camera calibration (`userData/gestures.json`,
   * `userData/gesture-calibration.json`). Desktop-only, like everything above: an agent that could
   * write the catalogue could give itself a gesture that says anything the grammar accepts.
   */
  /** Every trained gesture. Read by the board's catalogue and by the wizard. */
  'gesture:library': () => GestureLibrary;
  /** Create or rename a gesture, and set the words it stands for. Never touches its samples. */
  'gesture:saveGesture': (input: SaveGestureInput) => { ok: boolean; library: GestureLibrary; id?: string; error?: string };
  /** Remove a gesture. William's own catalogue, so his click in the UI is the approval. */
  'gesture:deleteGesture': (id: string) => { ok: boolean; library: GestureLibrary; error?: string };
  /**
   * One training example: 42 normalised numbers, never an image. Called by the VISION PAGE only,
   * and only after the START button — the capture and the consent are the same click.
   */
  'gesture:addSample': (input: {
    gestureId: string;
    keyframes: number[][];
    /** The second hand, for a two-handed gesture. Refused if it is missing or the wrong length. */
    offhand?: number[][];
    /** Where the hand was at each keyframe, for a travel gesture. One point per keyframe. */
    path?: { x: number; y: number }[];
    /** Pose features per keyframe: seven numbers each, which sharpen the geometric pose model. */
    pose?: number[][];
    camera?: string;
    /** Which alternative take this is — the sloppy one, the angled one, the left hand. */
    variant?: SampleVariant;
  }) => {
    ok: boolean;
    verdict: SampleVerdict;
    library: GestureLibrary;
    count: number;
    needed: number;
    /** The example just stored, so a RETAKE can drop exactly the one it replaces. */
    sampleId?: string;
  };
  /**
   * Throw away every example of one gesture, so it can be trained again from nothing.
   *
   * Destructive, and deliberately so: a retry exists because the last set was wrong, and adding
   * good examples on top of bad ones leaves a class straddling both. The wizard's own button, on
   * the gesture named on screen, is the approval docs/07 requires.
   */
  'gesture:resetSamples': (gestureId: string) => { ok: boolean; library: GestureLibrary; error?: string };
  /** Remove one example: the one whose thumbnail is on screen, or one the audit condemned. */
  'gesture:dropSample': (input: { gestureId: string; sampleId: string }) => {
    ok: boolean;
    library: GestureLibrary;
    error?: string;
  };
  /**
   * Add or remove a keyframe before recording starts. Discards the gesture's examples, because a
   * two-keyframe recording cannot answer what a third keyframe looked like.
   */
  'gesture:setFrames': (input: { gestureId: string; frames: FrameCount }) => {
    ok: boolean;
    library: GestureLibrary;
    dropped: number;
    error?: string;
  };
  /**
   * One hand or two. Like the keyframe count, it discards the gesture's examples: a one-handed
   * recording cannot answer what the second hand was doing.
   */
  'gesture:setMode': (input: { gestureId: string; mode: HandMode }) => {
    ok: boolean;
    library: GestureLibrary;
    dropped: number;
    error?: string;
  };
  /** Whether this gesture is defined by where it goes as well as by its shape. Keeps its examples. */
  'gesture:setTravel': (input: { gestureId: string; travel: boolean }) => {
    ok: boolean;
    library: GestureLibrary;
    error?: string;
  };
  /**
   * Leave-one-out accuracy over the recorded examples, per-gesture separation, measured travel
   * axes, and the threshold each gesture's own data asks for. Read-only.
   */
  'gesture:analysis': () => Analysis;
  /** Write those fitted thresholds in: the training data changing the recogniser. */
  'gesture:tune': () => {
    ok: boolean;
    library: GestureLibrary;
    changed: { name: string; from: number; to: number }[];
    before: number;
    after: number;
    note: string;
  };
  /**
   * Audit the catalogue: which examples would be misread as a different gesture, and which
   * gestures are therefore not usable. Read-only, and safe to call at any time.
   */
  'gesture:health': () => LibraryHealth;
  /** Drop every example the audit condemned, and nothing else. */
  'gesture:repair': () => { ok: boolean; library: GestureLibrary; dropped: number; note: string };
  /** How the cameras are aimed and how far William reaches. Null before the first calibration. */
  'gesture:calibration': () => CalibrationProfile | null;
  /** Written by the wizard when a calibration pass finishes. Vision page only. */
  'gesture:saveCalibration': (profile: CalibrationProfile) => { ok: boolean; error?: string };
  /**
   * Enter or leave the calibration and training wizard: the camera window grows, centres and shows
   * the guided flow, then goes back to being a monitor.
   */
  'gesture:train': (on: boolean) => GestureStatus;

  /**
   * What voice control would do if it were running: which engine files exist, which wake phrase,
   * and why it is not listening yet. Read-only — there is no switch until there is a listener.
   */
  'voice:status': () => VoiceStatus;
  /**
   * Voice on or off, remembered. USER ONLY: in neither AGENT_METHODS nor REMOTE_METHODS, because it opens
   * a microphone. Off is the hard mute — the wake sidecar, the speech engine and the capture window all
   * stop. See docs/07-SECURITY.md, Voice.
   */
  'voice:setEnabled': (on: boolean) => VoiceStatus;
  /** One sentence from the capture window: a WAV, or why there is none. CAPTURE WINDOW ONLY. */
  'voice:captured': (capture: VoiceCapture) => { ok: boolean };
  /**
   * A command typed into the hologram window (or the corner prompt) instead of spoken. Main
   * pushes it to the board as `voice:heard`, so it takes exactly the path a sentence takes.
   */
  'voice:typed': (text: string) => { ok: boolean };

  /* ── JARVIS Voice: the hologram window, speech, voice profiles, desktop control (docs/11) ── */
  'hologram:status': () => HologramStatus;
  /** User-only. Opens the window now and on every start, or closes it and stops doing so. */
  'hologram:setEnabled': (on: boolean) => HologramStatus;
  /** From the hologram window: minimise itself (close is minimise, docs/11). */
  'hologram:minimize': () => { ok: boolean };
  /** The VOICE button: enable the window if it is not, open or restore it, and give it focus. */
  'hologram:open': () => HologramStatus;
  /** From the hologram window: REALLY close it (voice keeps running). User-only. */
  'hologram:close': () => { ok: boolean };
  /** Close the window AND switch the microphone off and stop speaking. Never the computer. User-only. */
  'hologram:shutdown': () => { ok: boolean };
  /** DESK layout on monitor one, full height, or back to the square. User-only. */
  'hologram:setDesk': (on: boolean) => HologramStatus;
  /**
   * From the hologram window's size grip: resize it to `{ w, h }` DIPs (clamped 320–1600). Sizes
   * the window only; main's `resize` handler is what saves `hologram.size`. Refused in DESK. User-only.
   */
  'hologram:setSize': (size: HologramSize) => HologramStatus;
  /**
   * The Workbench layout (2026-11-30, docs/14): the JARVIS window fills one display (`on`), or goes
   * back where it was. `display` chooses which and is remembered as `hologram.workbench.display`
   * ('window', a monitor number, or 'next' for the D key). It lays out this window and writes that
   * one view preference; it grants nothing and opens nothing. USER ONLY, in neither AGENT_METHODS
   * nor REMOTE_METHODS; the window itself may call it (HOLOGRAM_ALLOWED).
   */
  'hologram:setWorkbench': (req: WorkbenchRequest) => HologramStatus;
  /**
   * A deed (2026-11-30, wave 3; packages/shared/workbench-deeds.ts is the closed list): something a
   * selection inside the globe asks main to DO: bring a terminal forward, open an editor, show a file
   * in Explorer, show the board's node, start a service, or hand an agent his own spoken words (a
   * brief). Nothing on the list stops, deletes, discards, approves or answers. `by` is who asked, as
   * the window says; main does not take that on trust for a brief (src/main/services/workbench-door.ts:
   * the words must be in a sentence the voice pipeline itself heard in the last 15 seconds, once).
   * THE JARVIS WINDOW ALONE (WORKBENCH_METHODS: `registerIpc` checks the sender), and only while its
   * globe is inside; in neither AGENT_METHODS nor REMOTE_METHODS. A refusal is words he can read.
   */
  'hologram:deed': (deed: WorkbenchDeed, by: DeedBy) => DeedResult;
  /**
   * The wrist (2026-11-30, wave 3; packages/shared/workbench-ticks.ts): the Workbench saying one of
   * its own hand's events happened, so the watch may tick. One of six words (`WINDOW_TICK_KINDS`);
   * anything else is refused. Answers whether a haptic went to the gesture daemon, and says nothing
   * about a hand. THE JARVIS WINDOW ALONE (WORKBENCH_METHODS), rate-limited in main, and main sends
   * nothing unless the Workbench has the hands and a watch is streaming.
   */
  'hologram:tick': (kind: WindowTickKind) => boolean;
  /**
   * THE MATRIX (2026-12-05; packages/shared/matrix-focus.ts, docs/11 § The matrix beside the globe,
   * docs/14 § The view's HUD): what is in focus by the rule (the Workbench's choice, the board's
   * selection, the console's main agent), the folder it reads (its vault, its git repo, or its own
   * folder) and that folder's notes and links. A path is shown only when a node on a board holds it.
   * Read-only. The board window and the JARVIS window alone (`registerIpc`); not an agent's, not remote.
   */
  'vault:matrix': (ask: MatrixAsk) => MatrixResult;
  /** Microphone levels while LISTENING, thirty a second, for the globe. CAPTURE WINDOW ONLY. */
  'voice:levels': (levels: AudioLevels) => { ok: boolean };
  /**
   * The capture window's tracks: open, speech begun, closed (2026-09-27). The LISTENING light is
   * driven by this alone, so it is on exactly while a track is. CAPTURE WINDOW ONLY.
   */
  'voice:mic': (state: VoiceMicState) => { ok: boolean };

  /* ── One turn at a time (docs/11 § One turn at a time, 2026-09-27). All user-only. ── */
  /** The turn as it stands: phase, step, transcript, question, a held sentence. Read-only. */
  'turn:state': () => TurnState;
  /**
   * The board window ends a turn it owns (a sentence it acted on through actOnIntent). Main waits
   * for the line to be spoken, then DONE. A report for any other turn is ignored. The board only.
   */
  'turn:report': (report: TurnReport) => { ok: boolean };
  /** STOP (Esc): halt the desktop, stop speaking, drop a held sentence, READY. Opens nothing. */
  'turn:stop': () => { ok: boolean };
  /**
   * The themed confirmation window pressed a button (src/main/services/confirm-window.ts). The
   * ONLY channel that window may call, and callable by nothing else; an index outside the
   * question's buttons is the refusal.
   */
  'confirm:answer': (id: string, index: number) => { ok: boolean };
  /**
   * A sentence the grammar did not understand: JARVIS composes a spoken reply (headless claude -p,
   * no tools) and says it from main. User-only; the model cannot call anything (docs/11 § Conversation).
   */
  'converse:ask': (req: { text: string; source: 'voice' | 'typed' }) => { reply: string; source: 'model' | 'fallback'; ms: number };

  'speech:status': () => SpeechStatus;
  /** User-only. */
  'speech:setEnabled': (on: boolean) => SpeechStatus;
  /** Say a line in JARVIS's voice. User-only: an agent may not put words in his mouth. */
  'speech:say': (req: SpeechRequest) => { ok: boolean; error?: string };
  'speech:stop': () => { ok: boolean };
  /** User-only. Speak with Windows' voice, or with a recorded profile through the synthesis server. */
  'speech:setBackend': (req: { backend: SpeechBackend; profile?: string }) => SpeechStatus;
  /** User-only. The Windows voice (`speech.voice`), one of the installed names in `SpeechStatus.voices`, or '' to choose. */
  'speech:setVoice': (name: string) => SpeechStatus;
  /**
   * The session picker (2026-09-27): show only one Claude Code session on the globe, or all of them
   * (null). The id must be one the activity feed has seen. User-only; the hologram window.
   */
  'hologram:setSessionFilter': (id: string | null) => { ok: boolean; filter: string | null; error?: string };

  /** Voice profiles: datasets William records of his own voice (docs/11 § Voice profiles). */
  'profile:list': () => VoiceProfileSummary[];
  'profile:read': (name: string) => VoiceProfile | null;
  /** Creates the profile folder with every line unrecorded. User-only. */
  'profile:create': (name: string) => { ok: boolean; profile?: VoiceProfile; error?: string };
  /** Opens the microphone for ONE line, writes ONE wav into the profile folder. User-only. */
  'profile:record': (req: ProfileRecordRequest) => ProfileRecordResult;
  /** Plays a recorded line back. User-only. */
  'profile:play': (req: { profile: string; lineId: string }) => { ok: boolean; error?: string };
  /** Set or correct a line's transcript (an imported clip's, mostly). User-only. */
  'profile:setText': (req: { profile: string; lineId: string; text: string }) => { ok: boolean; error?: string };

  'desktop:status': () => DesktopStatus;
  /** User-only. The one switch for moving anything on the desktop. OFF by default. */
  'desktop:setEnabled': (on: boolean) => DesktopStatus;
  'desktop:windows': () => DesktopWindow[];
  'desktop:apps': () => AppEntry[];
  /** Run a plan, step by step, reporting each as `desktop:state`. User-only. */
  'desktop:run': (plan: DesktopPlan) => DesktopResult;
  /** Stop the running plan at once. */
  'desktop:halt': () => { ok: boolean };
  /**
   * M13.3, the planner (docs/11 § Slice 2). A desktop request the rule grammar did not match:
   * main asks headless `claude -p` (no tools) for a plan, drops anything outside docs/07 with
   * `normalisePlan`, speaks the line back, then runs it with `runPlan` under the same switch, cap
   * and halt. `handled: false` means not the planner's (desktop control or the planner off, no
   * desktop verb, not a desktop request), and conversation answers instead. User-only: the board
   * and the hologram window; never AGENT_METHODS or REMOTE_METHODS.
   */
  'desktop:plan': (sentence: string) => { handled: boolean; ok: boolean; reply?: string; say?: string; ask?: string; steps?: number; dropped?: string[]; error?: string };

  /* ── fork H, 2026-09-26: TRAIN ACTION (docs/07 § JARVIS Voice). All user-only; the hologram window. ── */
  /** Light on: the helper records mouse and keyboard until `desktop:recordStop`. Refused while recording. */
  'desktop:recordStart': () => { ok: boolean; error?: string };
  /** Light off: the recording, coalesced into steps, not yet saved. */
  'desktop:recordStop': () => { ok: boolean; recording?: ActionRecording; error?: string };
  'desktop:recordStatus': () => RecordStatus;
  /** Name it and keep it: userData/desktop/recordings/<id>.json. Never deleted by a channel. */
  'desktop:actionSave': (req: { name: string; description: string; recording: ActionRecording }) => { ok: boolean; action?: SavedAction; error?: string };
  'desktop:actionList': () => SavedAction[];
  /** Replay a saved action with adaptation, under the desktop switch and the same halt. */
  'desktop:actionRun': (req: { id: string }) => { ok: boolean; error?: string };

  /* ── fork G, 2026-09-26: spoken controls for the JARVIS Voice window, and dictation ── */
  /**
   * Perform a control in the hologram window by voice or from the board: a panel, a dropdown, a
   * switch, a button, close, shut down. User-only (the board and the hologram windows). Main opens
   * the window if it must and pushes the `hologram:control` event; the renderer presses the
   * control with that `data-control` id. `shutdown` also closes the microphone and stops speech.
   */
  'hologram:control': (control: HologramControl) => { ok: boolean; said: string; error?: string };
  /**
   * Run a saved desktop action by its spoken name. User-only. Main matches the name against
   * what TRAIN ACTION recorded, says which one it is about to run, and runs it under the desktop
   * switch (refused when desktop control is off, as `desktop:run` is).
   */
  'hologram:runAction': (name: string) => { ok: boolean; name?: string; error?: string };
  /**
   * Dictation (docs/07 § Voice): one press or hotkey to start, one to stop; the microphone opens
   * only then; the transcript is typed into whatever has focus and written nowhere. User-only.
   */
  'dictate:toggle': () => DictateStatus;
  'dictate:status': () => DictateStatus;
  /**
   * 2026-09-27 (docs/11 § Reaching into windows): aim dictation at a named window ("transcribe
   * into JARVIS-TQR"), press Enter there ("send it"), clear it ("stop transcribing"), or ask.
   * Per app run; needs desktop.enabled; never a sign-in window or a bare shell. User-only.
   */
  'dictate:setTarget': (req: DictateTargetRequest) => DictateTargetResult;
  /**
   * 2026-09-27: a chip's terminal on monitor one's left 62%, JARVIS beside it on the right (the
   * SPLIT layout, which writes nothing to settings), or back. Needs desktop.enabled. User-only.
   */
  'hologram:split': (req: HologramSplitRequest) => HologramSplitResult;

  /*
   * ── Gesture control of the desktop (docs/13-GESTURE.md, packages/shared/gesture-os-status.ts) ──
   *
   * ALL USER-ONLY: in neither AGENT_METHODS nor REMOTE_METHODS, and held there by
   * test/gesture-os-contract.test.ts. An agent cannot switch hands on and a phone cannot (S5).
   * The board and the JARVIS window may call them (HOLOGRAM_ALLOWED), exactly as the DESKTOP switch.
   * The names are spelled once, in GESTURE_OS_CHANNELS; the service is src/main/services/gesture-os.ts.
   */
  /** The whole state in one read. The same shape is pushed as the `gestureOs:state` event. */
  'gestureOs:status': () => GestureOsStatus;
  /**
   * The one switch (`gesture.os.enabled`, default OFF). On: start the daemon and the injector, run
   * the systems check, and stop at `paused`. ALWAYS paused: switching on never arms (S2). Off:
   * release everything first, then stop both.
   */
  'gestureOs:setEnabled': (on: boolean) => GestureOsReply;
  /**
   * Arm, from `paused` only, and only when nothing is halting. Refused with a sentence otherwise.
   * `'hand'`: a person pressed ARM or chose it in the palette, and it arms at once. Anything else,
   * nothing included, is a SENTENCE: nothing arms yet, the reply carries `code: 'show-hand'`, and
   * gestures arm only when one hand is held up to the screen within ten seconds (docs/13 § Voice).
   */
  'gestureOs:resume': (by?: 'hand' | 'workbench-out' | 'workbench-out-sentence') => GestureOsReply;
  /** Release everything and stop driving. Always allowed. */
  'gestureOs:pause': (by?: 'sentence') => GestureOsReply;
  /**
   * Clear a latched emergency stop (S3). Leaves it `paused`, never armed. Sent only from a real key
   * press or a real click on the control: never from a sentence, never from a gesture.
   */
  'gestureOs:rearm': () => GestureOsReply;
  /** Run the ten-line systems check again and answer with it. Drives nothing. */
  'gestureOs:check': () => GestureOsReply;
}

export type Channel = keyof SkynetApi;

export const CHANNELS = [
  'board:load',
  'board:loadRoom',
  'board:list',
  // 2026-09-27: what the conversation can see of the board. The board window only.
  'board:context',
  'display:info',
  'app:version',
  'update:status',
  'update:check',
  'update:install',
  'app:autostart',
  'app:setAutostart',
  'settings:read',
  'settings:setPlan',
  'settings:addUsageReadings',
  'settings:setUiScale',
  'window:maximize',
  'window:minimize',
  'window:state',
  'target:resolveNode',
  'target:resolveBoard',
  'target:verify',
  'pick:target',
  'mosaic:forNode',
  'mosaic:boardTile',
  'usage:summary',
  'usage:routes',
  'hardware:snapshot',
  'models:status',
  'models:setFableReset',
  'away:status',
  'away:sleepNow',
  'away:wake',
  'away:setMode',
  'prompt:pickFiles',
  'prompt:describeFiles',
  'prompt:send',
  'prompt:build',
  'mailbox:list',
  'mailbox:send',
  'mailbox:archive',
  'artifact:resolve',
  'artifact:resolveBoard',
  'drag:startFile',
  'explorer:list',
  'explorer:open',
  'explorer:drag',
  'ingest:classify',
  'ingest:create',
  'watch:board',
  'node:add',
  'node:paste',
  'jarvis:summon',
  'avatar:frames',
  'avatar:status',
  'avatar:setEnabled',
  'avatar:preview',
  'avatar:watchNodes',
  'task:status',
  'task:runNow',
  'finance:status',
  'schedule:calendar',
  'node:open',
  'node:visits',
  'session:start',
  'session:stop',
  'session:list',
  'session:resumeCommand',
  'terminal:open',
  'service:start',
  'service:stop',
  'service:list',
  'service:tail',
  'phantom:list',
  'phantom:propose',
  'phantom:approve',
  'phantom:dismiss',
  'command:apply',
  'command:undo',
  'command:redo',
  'command:history',
  'command:confirmDestructive',
  'remote:status',
  'remote:setEnabled',
  'remote:pairCode',
  'remote:revoke',
  'remote:tailscaleServe',
  // 2026-12-05: the link (docs/15-LINK.md). Desktop-only, every one (test/link-contract.test.ts).
  'link:status',
  'link:set',
  'link:pair',
  'link:unpair',
  'link:runTests',
  'link:show',
  'gesture:status',
  'gesture:setEnabled',
  'vision:report',
  'vision:events',
  'gesture:library',
  'gesture:saveGesture',
  'gesture:deleteGesture',
  'gesture:addSample',
  'gesture:resetSamples',
  'gesture:dropSample',
  'gesture:setFrames',
  'gesture:setMode',
  'gesture:setTravel',
  'gesture:analysis',
  'gesture:tune',
  'gesture:health',
  'gesture:repair',
  'gesture:calibration',
  'gesture:saveCalibration',
  'gesture:train',
  'voice:status',
  'voice:setEnabled',
  'voice:captured',
  'voice:levels',
  'voice:mic',
  'voice:typed',
  // 2026-09-27: one turn at a time
  'turn:state',
  'turn:report',
  'turn:stop',
  'hologram:status',
  'hologram:setEnabled',
  'hologram:minimize',
  'hologram:open',
  'hologram:close',
  'hologram:shutdown',
  'hologram:setDesk',
  'hologram:setSize',
  'hologram:setWorkbench',
  // 2026-11-30, wave 3: what the Workbench may ask main to do, and its wrist. The JARVIS window alone.
  'hologram:deed',
  'hologram:tick',
  // 2026-12-05: the dot matrix beside the globe and in the Workbench's view. Read-only.
  'vault:matrix',
  'hologram:setSessionFilter',
  'confirm:answer',
  'converse:ask',
  'speech:status',
  'speech:setEnabled',
  'speech:say',
  'speech:stop',
  'speech:setBackend',
  'speech:setVoice',
  'profile:list',
  'profile:read',
  'profile:create',
  'profile:record',
  'profile:play',
  'profile:setText',
  'desktop:status',
  'desktop:setEnabled',
  'desktop:windows',
  'desktop:apps',
  'desktop:run',
  'desktop:halt',
  // M13.3, 2026-09-27: the planner
  'desktop:plan',
  // fork H, 2026-09-26: TRAIN ACTION
  'desktop:recordStart',
  'desktop:recordStop',
  'desktop:recordStatus',
  'desktop:actionSave',
  'desktop:actionList',
  'desktop:actionRun',
  // fork G, 2026-09-26
  'hologram:control',
  'hologram:runAction',
  'dictate:toggle',
  'dictate:status',
  // 2026-09-27: a dictation target window, and the split beside a terminal (user-only).
  'dictate:setTarget',
  'hologram:split',
  // 2026-11-28: the console (docs/12).
  'console:roster',
  'console:status',
  'console:start',
  'console:buffer',
  'console:write',
  'console:send',
  'console:resize',
  'console:seen',
  'console:showBoard',
  'console:voice',
  // 2026-11-28, slice 2: preferences, the feed, the queue, uploads, groups, the kit, agent to agent.
  'console:env',
  'console:prefs',
  'console:choose',
  'console:setMain',
  'console:feed',
  'console:ci',
  'console:vault',
  'console:upload',
  'console:groupSave',
  'console:groupRemove',
  'console:groupPost',
  'console:groupFeed',
  'console:candidates',
  'console:addAgent',
  'console:loadout',
  'console:openUrl',
  'agent:send',
  'agent:roster',
  'group:read',
  // 2026-11-28, slice 3: this machine's folders, and agents asking for access.
  'console:setFolders',
  'console:restart',
  'console:browse',
  'console:requests',
  'console:answerRequest',
  'agent:request',
  // 2026-12-05: JARVIS Voice's conversation, read-only, for the console's JARVIS pane.
  'console:jarvis',
  // 2026-12-05: linking a vault's notes, from the vault's cloud. The console window's own.
  'console:vaultLinksPlan',
  'console:vaultLinksApply',
  'console:vaultLinksUndo',
  // docs/13: gesture control of the desktop. User-only, every one (test/gesture-os-contract.test.ts).
  'gestureOs:status',
  'gestureOs:setEnabled',
  'gestureOs:resume',
  'gestureOs:pause',
  'gestureOs:rearm',
  'gestureOs:check'
] as const satisfies readonly Channel[];

/**
 * ── What an agent may reach ───────────────────────────────────────────────────────────────────
 *
 * This is the entire authority of JARVIS Prime, and of anything else that arrives over the
 * control channel. It is a subset of what the renderer can do, chosen against the authority table
 * in docs/07-SECURITY.md, and it is written as a list of things granted rather than a list of
 * things denied — a channel added to CHANNELS later is unreachable by an agent until someone
 * deliberately adds it here.
 *
 * Read the omissions as carefully as the entries:
 *
 * - `settings:setPlan`, `settings:addUsageReadings` and anything else that writes settings. docs/07: "settings, allowlists and
 *   elevation are user-only". An agent that can edit the allowlist has no allowlist.
 * - `command:confirmDestructive`. This is the approval dialog itself. An agent calling it would be
 *   asking the user a question in its own voice and then reading the answer as consent —
 *   docs/07's "agents may never approve permission prompts" is exactly this.
 * - `pick:target`. Summons a native file dialog. An agent must not be able to put a modal in front
 *   of William that he might dismiss by reflex.
 * - `command:undo` / `command:redo`. The undo stack is shared with the user and is not per-actor.
 *   An agent reaching for undo does not revert its own work, it reverts whatever happened last,
 *   which may well be William's. Prime directive 5 gives HIM the undo, not the agent.
 * - `drag:startFile`. A drag-out hands a real file to whatever the OS drops it on.
 * - `prompt:send`, `prompt:pickFiles`, `prompt:describeFiles`. The prompt node types into William's
 *   own logged-in claude.ai conversation and reads files off his disk to attach to it. An agent
 *   that could call these could speak in his voice to the Face and ship any file it named.
 * - `phantom:approve`, `phantom:dismiss`. The tick and the cross on a recommended node. An agent
 *   that could approve its own suggestion would be adding nodes with a fake audit trail; it may
 *   withdraw its OWN suggestion through `command:apply`, where the bus checks whose it is.
 * - `gesture:setEnabled`, `gesture:status`, `vision:report`, `vision:events`. The cameras. An agent
 *   that could switch on manual control could switch on the webcams in William's room, and could
 *   then forge gestures through `vision:events` to move the board without anyone typing anything.
 *   Main additionally accepts `vision:*` from the vision window alone, by checking the sender.
 *
 * `command:apply` IS here, because it is the one door every board mutation goes through — schema
 * validation, snapshot, inverse, history. Letting an agent edit the board means letting it use
 * that door. What it does not mean is letting it walk through the lock: see `callAsAgent`.
 */
export const AGENT_METHODS = [
  // Read the board and what it points at.
  'board:load',
  'board:loadRoom',
  'board:list',
  'settings:read',
  'target:resolveNode',
  'target:resolveBoard',
  'target:verify',
  'artifact:resolve',
  'artifact:resolveBoard',
  'ingest:classify',
  'usage:summary',
  'usage:routes',
  /*
   * The machine's hardware readings. docs/07: "Read board, telemetry, sessions, codex — Allowed,
   * always." It is read-only and names nothing on disk, and it lets JARVIS answer "why is the build
   * slow" or "is the GPU hot" from measurement instead of asking William to look. The cost is
   * bounded in main: readings are cached for seconds, so an agent asking in a loop spawns nothing.
   */
  'hardware:snapshot',
  /*
   * A file explorer node's folder listing. Read-only, scoped to a folder the board already declares,
   * and a Claude Code agent can read that folder directly anyway, so refusing it here would only make
   * JARVIS ask William what is in a folder it can already see. `explorer:open` and `explorer:drag`
   * are NOT here: one opens files with their default app, the other hands a file to whatever the OS
   * drops it on.
   */
  'explorer:list',
  // Which model a launch will get, and why. Telemetry, read-only. `models:setFableReset` is NOT here.
  'models:status',
  // Sessions and terminals on nodes the board already declares.
  'session:start',
  'session:stop',
  'session:list',
  'session:resumeCommand',
  // 2026-11-28: one agent to another, through skynet-comms and nothing else (docs/07 § The console).
  'agent:send',
  'agent:roster',
  'group:read',
  'agent:request',
  'terminal:open',
  'service:list',
  'service:tail',
  // Open a node's real target — the same thing a double click does.
  'node:open',
  // Change the board.
  'node:add',
  'command:apply',
  'command:history',
  // Sketch recommended nodes. Approving or dismissing one is William's tick and cross, not here.
  'phantom:list',
  'phantom:propose',
  // Talk to the other half of JARVIS.
  'mailbox:list',
  'mailbox:send',
  'mailbox:archive'
] as const satisfies readonly Channel[];

export type AgentMethod = (typeof AGENT_METHODS)[number];

const AGENT_METHOD_SET: ReadonlySet<string> = new Set(AGENT_METHODS);

export function isAgentMethod(value: string): value is AgentMethod {
  return AGENT_METHOD_SET.has(value);
}

/**
 * ── What a remote device may reach ────────────────────────────────────────────────────────────
 *
 * A remote device is William on his phone, tablet or laptop, through the remote bridge
 * (docs/08-REMOTE.md). It runs the same renderer the desktop does, so this list is the renderer's
 * surface minus everything that only makes sense at the PC or asks for a decision the PC must make.
 * Granted, never denied: a channel added to CHANNELS later is unreachable remotely until it is
 * deliberately added here, and a test holds it to CHANNELS (test/remote-protocol.test.ts).
 *
 * The omissions, read as carefully as the entries:
 * - `display:info` is answered on the device itself (its screen, not the PC's).
 * - Native dialogs on the PC's screen: `pick:target`, `prompt:pickFiles`, `command:confirmDestructive`.
 *   Nobody at the PC is there to answer them. Anything else that would raise one refuses with
 *   "confirm on the desktop" (services/remote-context.ts).
 * - The PC's own files and programs: `node:open`, `terminal:open`, `explorer:open`, `explorer:drag`,
 *   `drag:startFile`, `ingest:*`, `prompt:describeFiles`. Opening a document on a desktop you are
 *   not sitting at does nothing useful, and runs code in the worst case.
 * - Settings and grants: `settings:setPlan`, `settings:addUsageReadings`, `models:setFableReset`, `away:setMode`,
 *   `app:autostart`/`app:setAutostart`, `avatar:setEnabled`, `avatar:preview`, and every `remote:*`
 *   channel. A paired phone cannot pair another device, change the rules, or turn remote off.
 * - `command:apply` IS here, rewritten on the way in (prepareRemoteCall): attributed to `remote`,
 *   `approved` stripped, destructive commands refused.
 */
export const REMOTE_METHODS = [
  'board:load',
  'board:loadRoom',
  'board:list',
  'app:version',
  'settings:read',
  'target:resolveNode',
  'target:resolveBoard',
  'target:verify',
  'mosaic:forNode',
  'mosaic:boardTile',
  'usage:summary',
  'usage:routes',
  'hardware:snapshot',
  'models:status',
  'away:status',
  'away:sleepNow',
  'away:wake',
  'prompt:send',
  'prompt:build',
  'mailbox:list',
  'mailbox:send',
  'mailbox:archive',
  'artifact:resolve',
  'artifact:resolveBoard',
  'explorer:list',
  'watch:board',
  'node:add',
  'node:paste',
  'jarvis:summon',
  'avatar:frames',
  'avatar:status',
  'task:status',
  'task:runNow',
  'session:start',
  'session:stop',
  'session:list',
  'session:resumeCommand',
  'service:start',
  'service:stop',
  'service:list',
  'service:tail',
  'phantom:list',
  'phantom:propose',
  'phantom:approve',
  'phantom:dismiss',
  'command:apply',
  'command:undo',
  'command:redo',
  'command:history',
  /*
   * The console, whole (William, 2026-11-28: "remotely launch or interact with running terminal
   * agents from the online interface"; asked which, he chose full control). A paired device may
   * start an agent, read its terminal, send it prompts and answer its permission prompts. That is
   * a shell on this PC from the phone, and docs/07 § The console says so in those words.
   * `console:showBoard` is not here: it moves a window on a desk nobody is at.
   */
  'console:roster',
  'console:status',
  'console:start',
  'console:buffer',
  'console:write',
  'console:send',
  'console:resize',
  'console:seen',
  // Slice 2: the same console on a device. `console:openUrl` is not here: a device opens the link itself.
  'console:env',
  'console:prefs',
  'console:choose',
  'console:setMain',
  'console:feed',
  'console:ci',
  'console:vault',
  'console:upload',
  'console:groupSave',
  'console:groupRemove',
  'console:groupPost',
  'console:groupFeed',
  'console:candidates',
  'console:addAgent',
  'console:loadout',
  'console:setFolders',
  'console:restart',
  'console:browse',
  'console:requests',
  'console:answerRequest'
] as const satisfies readonly Channel[];

export type RemoteMethod = (typeof REMOTE_METHODS)[number];

const REMOTE_METHOD_SET: ReadonlySet<string> = new Set(REMOTE_METHODS);

export function isRemoteMethod(value: string): value is RemoteMethod {
  return REMOTE_METHOD_SET.has(value);
}

export function isChannel(value: string): value is Channel {
  return (CHANNELS as readonly string[]).includes(value);
}

/**
 * ── What the vision page may reach ────────────────────────────────────────────────────────────
 *
 * The third door, and the narrowest. The vision window (services/vision.ts) carries the same
 * preload as the board window because it is the same bundle, so main is what narrows it: these two
 * channels from that window, nothing else from that window, and these two from nothing else.
 *
 * Both halves matter. Without the first, a page that is allowed to open a camera could also edit
 * the board, start a terminal, or type into William's claude.ai conversation. Without the second,
 * any page with the bridge could forge `vision:events` and drive the board by hand-written gesture.
 */
export const VISION_METHODS = [
  'vision:report',
  'vision:events',
  // Written only by the page that did the measuring, and only after a click on its own START.
  'gesture:addSample',
  // Training writes: retry, prune, reshape and repair. All of them touch only the gesture the
  // wizard is showing, all of them are behind a button in it, and none can reach the board.
  'gesture:resetSamples',
  'gesture:dropSample',
  'gesture:setFrames',
  'gesture:setMode',
  'gesture:setTravel',
  'gesture:tune',
  'gesture:repair',
  'gesture:saveCalibration'
] as const satisfies readonly Channel[];

export type VisionMethod = (typeof VISION_METHODS)[number];

const VISION_METHOD_SET: ReadonlySet<string> = new Set(VISION_METHODS);

export function isVisionMethod(value: string): value is VisionMethod {
  return VISION_METHOD_SET.has(value);
}

/**
 * Channels ONLY the voice capture window may call — and that window may call nothing else.
 *
 * The same double rule as the vision page, for the same reason: the page that can hear the room must not
 * be able to edit the board, and nothing else may slip a sentence into the speech engine as though it had
 * been spoken.
 */
export const VOICE_METHODS = ['voice:captured', 'voice:levels', 'voice:mic'] as const satisfies readonly Channel[];

const VOICE_METHOD_SET: ReadonlySet<string> = new Set(VOICE_METHODS);

export function isVoiceMethod(value: string): boolean {
  return VOICE_METHOD_SET.has(value);
}

/**
 * Channels BOTH the board and the vision page may call.
 *
 * The distinction matters and is easy to get backwards: VISION_METHODS is a grant AND a denial —
 * only the vision page may call those. These are a grant only. The wizard has to know which
 * gestures to ask for and how the cameras were last aimed, the board's catalogue reads the same two
 * things, and both need to be able to enter and leave the wizard — the board to start it, the
 * wizard to hand the window back when it is finished.
 *
 * `gesture:train` is the one write here, and it writes nothing but window layout and a page mode.
 */
export const VISION_SHARED = [
  'gesture:library',
  'gesture:health',
  'gesture:analysis',
  'gesture:calibration',
  'gesture:status',
  'gesture:train',
  'voice:status'
] as const satisfies readonly Channel[];

const VISION_SHARED_SET: ReadonlySet<string> = new Set(VISION_SHARED);

export function isVisionShared(value: string): boolean {
  return VISION_SHARED_SET.has(value);
}

/**
 * Channels the HOLOGRAM window may call, and nothing else (docs/11-JARVIS-VOICE.md).
 *
 * A grant only, like VISION_SHARED: the board may call all of these too. The hologram is a small
 * window with a microphone switch, a text box and a TRAIN panel; it may switch voice, speech and
 * desktop control on or off for William, type a command, record a profile line, and read status.
 * It may not edit the board, open files, or start sessions: the list below is the whole of it.
 */
export const HOLOGRAM_ALLOWED = [
  'app:version',
  'hologram:status',
  'hologram:minimize',
  'hologram:close',
  'hologram:shutdown',
  'hologram:setDesk',
  // 2026-09-27: the size grip. Sizes this window and nothing else.
  'hologram:setSize',
  // 2026-11-30: the Workbench layout (docs/14). Fills a display with this window, or puts it back.
  'hologram:setWorkbench',
  // 2026-11-30, wave 3: a deed from inside the globe, and a tick for the wrist (WORKBENCH_METHODS, below).
  'hologram:deed',
  'hologram:tick',
  // 2026-12-05: the dot matrix beside the globe and in the Workbench's view. Read-only (src/main/ipc.ts: this window and the board alone).
  'vault:matrix',
  // 2026-09-27: the session picker under the caption.
  'hologram:setSessionFilter',
  'converse:ask',
  'voice:status',
  'voice:setEnabled',
  'voice:typed',
  // 2026-09-27: the status strip reads the turn; its STOP (Esc) ends it. Not turn:report (the board's).
  'turn:state',
  'turn:stop',
  'speech:status',
  'speech:setEnabled',
  'speech:say',
  'speech:stop',
  'speech:setBackend',
  'speech:setVoice',
  'profile:list',
  'profile:read',
  'profile:create',
  'profile:record',
  'profile:play',
  'profile:setText',
  'desktop:status',
  'desktop:setEnabled',
  'desktop:windows',
  'desktop:apps',
  'desktop:halt',
  // M13.3, 2026-09-27: the text box's sentence, planned, read back, then run under runPlan's rules.
  'desktop:plan',
  // fork H, 2026-09-26: the TRAIN ACTION light, its save screen, the action list and RUN.
  'desktop:recordStart',
  'desktop:recordStop',
  'desktop:recordStatus',
  'desktop:actionSave',
  'desktop:actionList',
  'desktop:actionRun',
  // fork G, 2026-09-26: its own buttons by voice, a saved action's RUN, and the DICTATE button.
  'hologram:control',
  'hologram:runAction',
  'dictate:toggle',
  'dictate:status',
  // 2026-09-27: "transcribe into JARVIS-TQR", "send it", "split screen with JARVIS-TQR".
  'dictate:setTarget',
  'hologram:split',
  // docs/13: the GESTURE panel. The switch, pause, resume, re-arm and the systems check, as DESKTOP is.
  'gestureOs:status',
  'gestureOs:setEnabled',
  'gestureOs:resume',
  'gestureOs:pause',
  'gestureOs:rearm',
  'gestureOs:check'
] as const satisfies readonly Channel[];

const HOLOGRAM_ALLOWED_SET: ReadonlySet<string> = new Set(HOLOGRAM_ALLOWED);

export function isHologramAllowed(value: string): boolean {
  return HOLOGRAM_ALLOWED_SET.has(value);
}

/**
 * The themed confirmation window (src/main/services/confirm-window.ts) may call this and nothing
 * else, and nothing else may call it: a grant AND a denial, like VISION_METHODS. The question
 * itself reaches the page in its URL hash, so it has no reason to ask main for anything.
 */
export const CONFIRM_ALLOWED = ['confirm:answer'] as const satisfies readonly Channel[];

const CONFIRM_ALLOWED_SET: ReadonlySet<string> = new Set(CONFIRM_ALLOWED);

export function isConfirmMethod(value: string): boolean {
  return CONFIRM_ALLOWED_SET.has(value);
}

/**
 * The board window's frame controls (2026-09-27). A denial, not a grant: only the board window may
 * call these, and `registerIpc` checks the sender against `boardWindow()`, so the hologram, vision,
 * voice, confirm and face windows cannot maximise, minimise or read the board window. Neither list
 * an agent or a phone is served from names them (test/window-controls-contract.test.ts).
 */
export const WINDOW_METHODS = ['window:maximize', 'window:minimize', 'window:state'] as const satisfies readonly Channel[];

const WINDOW_METHOD_SET: ReadonlySet<string> = new Set(WINDOW_METHODS);

export function isWindowMethod(value: string): boolean {
  return WINDOW_METHOD_SET.has(value);
}

/**
 * Gesture control of the desktop (docs/13 § Safety, S5; packages/shared/gesture-os-status.ts).
 *
 * A denial as well as a grant, like WINDOW_METHODS: only the BOARD window and the JARVIS window may
 * call these, and `registerIpc` checks the sender, so the face, chat, vision, voice and
 * confirmation windows cannot switch hands on although they carry the same bridge. Neither list an
 * agent or a phone is served from names one (test/gesture-os-contract.test.ts). The pushed
 * `gestureOs:state` is an event, below.
 */
export const GESTURE_OS_METHODS = [
  'gestureOs:status',
  'gestureOs:setEnabled',
  'gestureOs:resume',
  'gestureOs:pause',
  'gestureOs:rearm',
  'gestureOs:check'
] as const satisfies readonly Channel[];

const GESTURE_OS_METHOD_SET: ReadonlySet<string> = new Set(GESTURE_OS_METHODS);

export function isGestureOsMethod(value: string): boolean {
  return GESTURE_OS_METHOD_SET.has(value);
}

/**
 * THE WORKBENCH'S CHANNELS (docs/14; docs/07 § The Workbench). Everything the JARVIS window may ASK
 * main for on the Workbench's behalf, and all of it: the layout, a deed, a tick for the wrist.
 *
 * A denial as well as a grant, like GESTURE_OS_METHODS but narrower: THE JARVIS WINDOW ALONE.
 * `registerIpc` checks the sender (`isHologramSender`), so the board, the console, a face, chat,
 * vision, voice or confirmation window cannot call one though it carries the same bridge; and none
 * is in AGENT_METHODS or REMOTE_METHODS, so `callAsAgent` and `callAsRemote` refuse them. (Until
 * 2026-11-30 `hologram:setWorkbench` was accepted from the board window too. Nothing there called
 * it: a sentence goes inside through `hologram:control`.)
 *
 * What main SENDS for the Workbench is WORKBENCH_EVENTS, below: events, to that window's
 * webContents alone, that nothing can ask for.
 */
export const WORKBENCH_METHODS = ['hologram:setWorkbench', 'hologram:deed', 'hologram:tick'] as const satisfies readonly Channel[];

const WORKBENCH_METHOD_SET: ReadonlySet<string> = new Set(WORKBENCH_METHODS);

export function isWorkbenchMethod(value: string): boolean {
  return WORKBENCH_METHOD_SET.has(value);
}

/**
 * THE CONSOLE'S CHANNELS, BY WHICH WINDOW MAY CALL EACH (docs/12; docs/07 § The console).
 *
 * Review 4, F8 (2026-11-30). Every SkynetOS window carries the same bridge, and until this the
 * console's channels were held to no window: a page in the board window, or in a face window, could
 * call `console:write` (raw keys, Enter included) or `console:send` and type into any embedded
 * session, its permission prompt among them. The Workbench's channels were held to the JARVIS window
 * by sender; the console's were held to nobody but three (`openUrl`, `voice`, `showBoard`).
 *
 * A denial as well as a grant, like WORKBENCH_METHODS, and TOTAL: every `console:*` channel has a row
 * (`satisfies Record<ConsoleChannel, …>`: one without a row does not compile, and
 * test/review4-senders.test.ts walks the table against the real `registerIpc`). `registerIpc` asks
 * `consoleCallRefusal` with who the sender IS, by the `webContents` main itself holds:
 *
 *   console   the console window. Its job is all of this but the sentence channel.
 *   board     the board window. It keeps what its pages call today: the roster the grammar is read
 *             against (and the other reads), and `console:voice`, a sentence it resolved.
 *   other     any other window with the bridge that main has no narrower rule for (a face window).
 *             It may read, as it could, and nothing else.
 *
 * The JARVIS window is not here because it is refused every one of these before this rule is asked
 * (HOLOGRAM_ALLOWED names no console channel), and so are the vision, voice and confirmation windows
 * by their own lists. There is no popout window: a popout session is a Windows Terminal, another
 * program with no bridge. A paired device does not come through `registerIpc` at all: it has the
 * console channels on REMOTE_METHODS, by William's choice of full control (docs/07), and an agent's
 * door (AGENT_METHODS) has none.
 *
 * WHAT THIS DOES NOT DO, said plainly: it does not tell his typed words from a page's invented ones.
 * `voice:typed` (the board's and the JARVIS window's) still becomes a sentence, and a sentence that
 * says "tell <agent> to ..." still reaches that agent through `console:voice`. What stands between
 * such a line and an agent's permission prompt is the screen check where the typing is done
 * (services/agent-pty.ts), not this table.
 */
export type ConsoleChannel = Extract<Channel, `console:${string}`>;

/** A window as main knows it, by the `webContents` it holds itself. Never by anything a page says. */
export type ConsoleCaller = 'console' | 'board' | 'other';

export interface ConsoleRule {
  /** The windows that may call it. */
  windows: readonly ConsoleCaller[];
  /** What it does, for the refusal: it follows "IT ". */
  does: string;
}

/** Answers a question and changes nothing: any SkynetOS window main has not narrowed further. */
const READS: readonly ConsoleCaller[] = ['console', 'board', 'other'];
/** The console window's own. */
const CONSOLE_ONLY: readonly ConsoleCaller[] = ['console'];

export const CONSOLE_CALLERS = {
  'console:roster': { windows: READS, does: 'reads which agents there are' },
  'console:status': { windows: READS, does: 'reads what each embedded session is doing' },
  'console:buffer': { windows: READS, does: "reads a session's recent terminal output" },
  'console:env': { windows: READS, does: 'reads whether SkynetOS is elevated and whether gh is there' },
  'console:prefs': { windows: READS, does: "reads the main agent, each agent's choices and the group chats" },
  'console:feed': { windows: READS, does: "reads a session's conversation as the hooks told it" },
  'console:ci': { windows: READS, does: "reads an agent's pull requests and workflow runs" },
  'console:vault': { windows: READS, does: "reads the notes and links of an agent's Obsidian vault, and how often each was opened" },
  'console:groupFeed': { windows: READS, does: "reads a group chat's posts" },
  'console:candidates': { windows: READS, does: 'reads the folders that have no agent yet' },
  'console:loadout': { windows: READS, does: 'reads the kit as one agent sees it' },
  'console:browse': { windows: READS, does: 'reads one level of the folder picker' },
  'console:requests': { windows: READS, does: 'reads what agents have asked for' },

  // Types into, answers, starts, restarts or reconfigures a session.
  'console:start': { windows: CONSOLE_ONLY, does: 'starts an agent, or hands a running one a task typed with its Enter' },
  'console:write': { windows: CONSOLE_ONLY, does: "sends keys into an agent's terminal, and Enter at a prompt answers it" },
  'console:send': { windows: CONSOLE_ONLY, does: 'types a line into an agent and presses Enter' },
  'console:choose': { windows: CONSOLE_ONLY, does: 'sets a model, an effort or a kit switch, and types /model or /effort into a running agent' },
  'console:restart': { windows: CONSOLE_ONLY, does: "ends an agent's session and starts it again" },
  'console:setFolders': { windows: CONSOLE_ONLY, does: 'changes where an agent works and the folders it may use' },
  'console:answerRequest': { windows: CONSOLE_ONLY, does: 'grants or declines what an agent asked for' },
  'console:groupPost': { windows: CONSOLE_ONLY, does: 'types a message into every member of a group, starting those not running' },

  // The console's own housekeeping.
  'console:resize': { windows: CONSOLE_ONLY, does: "sets the size of a session's terminal" },
  'console:seen': { windows: CONSOLE_ONLY, does: "marks a tab's DONE or NEEDS YOU as read" },
  'console:setMain': { windows: CONSOLE_ONLY, does: 'chooses which agent is the main one' },
  'console:upload': { windows: CONSOLE_ONLY, does: 'keeps a piece of a file attached to a prompt' },
  'console:groupSave': { windows: CONSOLE_ONLY, does: 'makes or edits a group chat' },
  'console:groupRemove': { windows: CONSOLE_ONLY, does: 'takes a group chat off the console' },
  'console:addAgent': { windows: CONSOLE_ONLY, does: 'puts a new agent node on the root board' },

  // The desk's alone (neither is on REMOTE_METHODS).
  'console:showBoard': { windows: CONSOLE_ONLY, does: 'shows the board window' },
  'console:openUrl': { windows: CONSOLE_ONLY, does: "opens a github.com page in this PC's browser" },
  // Read-only, but JARVIS Voice's: no other window, no device and no agent reads it (docs/07 § JARVIS Voice).
  'console:jarvis': { windows: CONSOLE_ONLY, does: "reads JARVIS Voice's spoken conversation" },
  // His vault's notes: previewed, written after a question, put back after a question. No device and no agent has them.
  'console:vaultLinksPlan': { windows: CONSOLE_ONLY, does: "previews links between the notes of an agent's Obsidian vault, writing nothing" },
  'console:vaultLinksApply': { windows: CONSOLE_ONLY, does: "writes the previewed links into an agent's Obsidian vault, after asking, keeping each original" },
  'console:vaultLinksUndo': { windows: CONSOLE_ONLY, does: "puts back the notes the last linking run wrote, after asking" },

  // A sentence, resolved by the one window that reads sentences.
  'console:voice': { windows: ['board'], does: 'carries out a sentence about an agent: show, status, start, stop, tell' }
} as const satisfies Record<ConsoleChannel, ConsoleRule>;

/**
 * Why this window may not call this console channel, in words; null when it may, and for a channel
 * that is not the console's. A `console:*` channel with no row (it cannot compile, but a page can
 * ask for any name) is refused to every window: undecided is never let through.
 */
export function consoleCallRefusal(channel: string, from: ConsoleCaller): string | null {
  if (!channel.startsWith('console:')) return null;
  const rule = (CONSOLE_CALLERS as Record<string, ConsoleRule | undefined>)[channel];
  if (!rule || !Object.prototype.hasOwnProperty.call(CONSOLE_CALLERS, channel)) return `"${channel}" IS A CONSOLE CHANNEL NOBODY HAS DECIDED WHO MAY CALL — NOT DONE`;
  if (rule.windows.includes(from)) return null;
  const who = rule.windows.length === 1 && rule.windows[0] === 'board' ? 'THE BOARD WINDOW' : rule.windows.includes('board') ? 'THE CONSOLE WINDOW OR THE BOARD WINDOW' : 'THE CONSOLE WINDOW';
  return `"${channel}" MAY ONLY BE CALLED BY ${who} — IT ${rule.does.toUpperCase()}. NOT DONE`;
}

/**
 * Events pushed from main to the renderer. Separate from the request/response channels above and
 * equally allowlisted — a session that starts, exits or dies has to reach the dock without the
 * renderer polling for it.
 */
export interface SkynetEvents {
  'sessions:changed': SessionInfo[];
  'services:changed': ServiceInfo[];
  /** A watched file changed. Carries the nodes that care, so the renderer can refresh just those. */
  'files:changed': { boardId: string; nodeIds: string[]; path: string; reason: string };
  /** The avatar's frames folder changed: any logo showing the avatar's face is redrawn. */
  'avatar:changed': { name: string };
  /** Sent to ONE face window: JARVIS started or stopped speaking in the window it belongs to. */
  'avatar:mood': { mood: AvatarMood };
  /** Sent to the BOARD window: a node with an animated-face logo started or stopped talking. */
  'avatar:nodeMood': { boardId: string; nodeId: string; mood: AvatarMood };
  /**
   * A mailbox message started a session on its own, or tried to.
   *
   * This reaches the UI because an autonomous launch that leaves no trace is worse than no
   * autonomous launch: William has to be able to see that something started, what asked for it,
   * and on which chip — without reading a log file.
   */
  'mail:dispatched': { file: string; subject: string; ok: boolean; nodeId?: string; error?: string };
  /**
   * A `monitor.system` node was activated. The node has no target on disk — it IS the reading — so
   * activating it opens the system monitor panel instead of opening a file. Sent by `openNode` in
   * src/main/ipc.ts, for the user only.
   */
  'monitor:open': { boardId: string; nodeId: string; name: string };
  /**
   * The merged calendar changed: an input file was edited, an iCal feed was fetched, or
   * `npm run schedule:week` rewrote it. Sent to the BOARD window alone (never broadcast to a
   * remote device), so every `panel.calendar` face repaints without a restart.
   */
  'schedule:calendar': CalendarStatus;
  /** Away mode changed phase or settings, or its run ended. The whole status. */
  'away:state': AwayStatus;
  /** The updater moved on: checking, downloading, ready. For the ABOUT box and one toast. */
  'update:state': UpdateStatus;
  /** One new transcript line or "while you were away" item from the away run. */
  'away:log': AwayLogEvent;
  /**
   * One recognised gesture, forwarded from the vision window to the board.
   *
   * Events, not landmarks: 21 points per hand per frame at 26 fps would be 40 kB a second of IPC
   * for the board to re-derive what the vision page already knows, and it would put raw camera
   * geometry into the window that holds the board. The board is told "a pinch closed here", which
   * is all it can act on anyway.
   */
  'gesture:event': ControlEvent;
  /** Manual control changed state: on, off, or unavailable with a reason. */
  'gesture:state': GestureStatus;
  /** Voice changed phase: off, starting, waiting for the wake phrase, hearing, transcribing. */
  'voice:state': VoiceStatus;
  /** The wake phrase was heard. The board summons the prompt to the middle of the screen. */
  'voice:wake': VoiceWake;
  /** A sentence, transcribed on this machine — or nothing, if nobody spoke. */
  'voice:heard': VoiceHeard;
  /** Sent to the CAPTURE WINDOW only: open the microphone for one sentence. */
  'voice:listen': VoiceListen;
  /** Sent to the CAPTURE WINDOW only: open the microphone for one profile line (docs/11). */
  'voice:record': ProfileRecordRequest;
  /** Speech playback: started, progressing, finished. The hologram pulses with it. */
  'speech:state': SpeechState;
  /** Desktop control: a plan is running, which step, or it has finished. */
  'desktop:state': DesktopState;
  /** Eight band levels and a loudness while a line plays; the globe distorts to them. Hologram only. */
  'speech:levels': AudioLevels;
  /** The same shape from the microphone while LISTENING. Hologram only. */
  'voice:levels': AudioLevels;
  /** What orbits the globe and what is at its centre (services/activity-feed.ts). Hologram only. */
  'hologram:scene': HoloScene;
  // 2026-12-05: which globe files say they belong together (imports, links), for the islands (docs/14 § Islands and inks).
  'hologram:relations': GlobeRelations;
  /**
   * 2026-12-05: the other machine (docs/15-LINK.md): this one's role, the peer's state and which way
   * work is moving. The JARVIS window only; it draws the laptop as the largest moon, or, on the
   * laptop, the moon at the centre and the PC as the globe beside it.
   */
  'hologram:link': LinkView;
  /** The same link, whole, for the LINK panel. The board and console windows of THIS machine only; never a device. */
  'link:state': LinkStatusView;
  /** A spoken command that presses a control in the hologram window. Hologram only. */
  'hologram:control': HologramControl;
  /** One turn at a time: the phase, the step, what was heard, a question, a held sentence. Board and hologram. */
  'turn:state': TurnState;
  /** fork G: dictation phase changed; the board and the hologram show it. */
  'dictate:state': DictateStatus;
  /** fork H: the TRAIN ACTION light: recording, how many steps, paused over a sign-in. Hologram only. */
  'desktop:recordState': RecordStatus;
  /** The board window was maximised, restored or resized; coalesced to one push per 100 ms. Board only. */
  'window:changed': WindowSnapshot;
  /** Every embedded session's status, on each change. The console window and remote devices. */
  'console:status': AgentStatus[];
  /** Terminal output from one embedded session, batched. The console window and remote devices. */
  'console:data': { sessionId: string; data: string };
  /** Bring this agent's tab to the front: JARVIS's "switch to …". The console window only. */
  'console:focus': { boardId: string; nodeId: string };
  /** One new line of a session's conversation. The console window and remote devices. */
  'console:feed': { sessionId: string; entry: FeedEntry };
  /** One new post in a group chat. The console window and remote devices. */
  'console:group': GroupPost;
  /** The preferences changed (a choice, the main agent, a group). The console window and remote devices. */
  'console:prefs': ConsolePrefs;
  /** The open requests changed. The console window and remote devices. */
  'console:requests': AccessRequest[];
  /** One new turn of JARVIS Voice's conversation, as it is logged. The console window ONLY: never a device. */
  'console:jarvis': ConverseTurn;
  /**
   * Gesture control of the desktop changed (docs/13): phase, indicator, the live trace, the check.
   * At most ten a second, plus at once on any phase or indicator change. Board and hologram only.
   */
  'gestureOs:state': GestureOsStatus;
  /**
   * Live hands for the Workbench (docs/14 § Presence; packages/shared/workbench-hands.ts): one sample
   * per camera frame, sent to the JARVIS window ALONE, and only while that window has the Workbench
   * layout (src/main/services/workbench-hands.ts). An event, not a channel: no window, agent or phone
   * can ask for it, and it carries numbers about a hand, never a picture. Hologram only.
   */
  'workbench:hands': WorkbenchHandSample;
  /**
   * The Workbench's map (docs/14 § The world; packages/shared/workbench-slots.ts): which file is in
   * which slot, and what the disk last said of each (a folder; gone). The whole map every time, as
   * the store gives it (`worldSnapshot()` in src/main/services/globe-atlas-store.ts), sent to the
   * JARVIS window ALONE while that window has the Workbench layout: on entering, when a slot changes
   * hands, and when a look at the disk changed an answer (src/main/services/workbench-world.ts).
   * An event, not a channel: no window, agent or phone can ask for it. Hologram only.
   */
  'workbench:world': WorldSnapshot;
  /**
   * "Since you left" (packages/shared/workbench-since.ts): what changed while he was not inside the
   * Workbench, built by main from sessions' transcripts and the disk (src/main/services/
   * workbench-since.ts) and sent to the JARVIS window ALONE each time its globe goes inside. Names,
   * who, when and how many: never content. An event, not a channel: nothing can ask for it. Hologram only.
   */
  'workbench:since': SinceReport;
  /**
   * Which agent is where, and which one is WAITING (packages/shared/workbench-agents.ts), built by
   * main (src/main/services/workbench-agents.ts) and sent to the JARVIS window ALONE while its globe
   * is inside: at once on entering, then on change, at most four a second. It shows a wait and
   * never answers one. An event, not a channel: nothing can ask for it. Hologram only.
   */
  'workbench:agents': AgentsReport;
}

export type EventName = keyof SkynetEvents;

export const EVENTS = ['sessions:changed', 'services:changed', 'files:changed', 'mail:dispatched', 'monitor:open', 'schedule:calendar', 'away:state', 'away:log', 'avatar:changed', 'avatar:mood', 'avatar:nodeMood', 'gesture:event', 'gesture:state', 'voice:state', 'voice:wake', 'voice:heard', 'voice:listen', 'voice:record', 'speech:state', 'desktop:state', 'update:state', 'speech:levels', 'voice:levels', 'hologram:scene', 'hologram:relations', 'hologram:link', 'link:state', 'hologram:control', 'dictate:state', 'desktop:recordState', 'window:changed', 'turn:state', 'console:status', 'console:data', 'console:focus', 'console:feed', 'console:group', 'console:prefs', 'console:requests', 'console:jarvis', 'gestureOs:state', 'workbench:hands', 'workbench:world', 'workbench:since', 'workbench:agents'] as const satisfies readonly EventName[];

/**
 * THE WORKBENCH'S EVENTS, all of them: hands, the map, what changed, the agents. Each is sent by
 * main to the JARVIS window's own webContents and to nothing else (never the board, never the
 * console, never a remote device), and only while that window's globe is inside.
 */
export const WORKBENCH_EVENTS = ['workbench:hands', 'workbench:world', 'workbench:since', 'workbench:agents'] as const satisfies readonly EventName[];

/** The shape contextBridge exposes on window.skynet. */
export type SkynetBridge = {
  [K in Channel]: (...args: Parameters<SkynetApi[K]>) => Promise<ReturnType<SkynetApi[K]>>;
} & {
  /** Subscribe to a pushed event. Returns an unsubscribe function. */
  on: <K extends EventName>(event: K, handler: (payload: SkynetEvents[K]) => void) => () => void;
  /**
   * Real filesystem paths for dropped File objects. `File.path` was removed in Electron 32+;
   * this wraps `webUtils.getPathForFile`, which only reads paths the user chose by dropping them.
   */
  pathsForFiles: (files: File[]) => string[];
};
