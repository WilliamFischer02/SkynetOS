import { ARMED_CONFIRM_WHY, pinchCanPress } from '@shared/gesture-os-words.js';
import type { Channel } from '@shared/ipc.js';

/**
 * THE RULE: while hands are armed, anything that destroys, discards or grants authority asks first;
 * opening and starting things does not.
 *
 * While hands are armed a pinch is a real left click (docs/13), and the owner's gestures control the
 * program as well as the cursor: opening a node is what a click is for, so a pinch opens, launches
 * and starts exactly as a mouse click does, the app's own confirmation included when its rules call
 * for one (outside the dev roots, an executable, elevated), which a hand cannot press either.
 *
 * What a stray pinch must not be able to do alone is what cannot be taken back or what hands
 * something authority. For that the action first asks in the confirmation window, the one surface a
 * gesture provably cannot press (docs/13 § Safety, S6: no button goes down while the cursor is over
 * a SkynetOS confirmation window, and the machine has no output that means "yes"). Not armed, it
 * asks nothing and changes nothing: the click is the approval, as it always was.
 *
 * The three lists below ARE the policy, by the channel each control ends in, and together they are
 * TOTAL: every channel the bridge exposes (CHANNELS, packages/shared/ipc.ts, which is all the
 * preload builds it from) is on exactly one of them. A channel on none fails the typecheck at
 * `EveryChannelIsDecided` below and fails test/armed-confirm.test.ts, so a control cannot be added
 * without someone deciding which side it is on. The test also holds every entry to the code: an
 * ASKS channel that is called without the gate fails, and so does a DOES_NOT_ASK channel that has
 * grown one.
 *
 * The JARVIS window cannot use the gate: `command:confirmDestructive` is not in HOLOGRAM_ALLOWED
 * (test/jarvis-voice-contract.test.ts holds it out). Its controls that ASK (TRAIN ACTION, DISCARD,
 * DESK ON, MIC ON, a profile's RECORD, starting DICTATE) go inert while armed and say to pause
 * first (HologramApp.tsx); Play is of the second kind and is left alone.
 *
 * The console window (docs/12; merged 2026-11-30) has no gate and needs none. It shows agents'
 * terminals and their permission prompts, so it is one of the windows a hand cannot press at all:
 * main hands its rectangle to the machine with every other SkynetOS window that is not the board or
 * JARVIS (`agentSurfaceBounds`, services/gesture-os.ts), which is the same veto the confirmation
 * window itself rests on. Asking there would add nothing, and that window could not ask well: it
 * may not read `gestureOs:status` (S5), so the gate would treat every press as armed. Its own
 * channels are therefore EXEMPT below as `elsewhere`, each saying what it does. The one console
 * channel THIS side reaches, `console:voice` (a sentence, through actOnIntent), asks before it
 * stops an agent. If the console is ever made pressable by a hand, the ones marked "would ask" need
 * a gate first.
 *
 * No store is imported here, so the store itself can use it: whoever asks hands in its own `toast`.
 */

/**
 * Destroys, discards or grants authority: asks first while hands are armed. Channel, and why it is
 * here. Where only one direction asks, the reason says which; the other is never held up.
 */
export const ARMED_ASKS = {
  'session:stop': 'kills a running session: what it was in the middle of is lost',
  'service:stop': 'ends a running process',
  'phantom:approve': 'writes a recommended node and its wires into the board (the tick the review named)',
  'phantom:dismiss': 'deletes a recommendation from the board file',
  'gesture:deleteGesture': 'deletes a trained gesture and every example of it; not on Ctrl+Z',
  'gesture:repair': 'drops every example the audit condemned; not on Ctrl+Z',
  'mailbox:send': "grants authority: mail to the hands is read into the next agent session's briefing",
  'mailbox:archive': 'moves a message out of the inbox',
  'remote:setEnabled': 'grants authority (ON only): opens this PC to paired devices',
  'remote:pairCode': 'grants authority: a device that enters the code is paired',
  'remote:revoke': 'forgets a paired device; it must be paired again',
  // The link (docs/15-LINK.md).
  'link:set': 'grants authority: makes this machine a satellite, points it at an address, or keeps its WSL runner awake',
  'link:pair': 'grants authority: this machine becomes a paired device of the PC and takes the work it hands over',
  'link:unpair': 'forgets the pairing with the PC on this side; it must be paired again',
  'link:runTests': 'starts work on both machines: a test run for minutes',
  'update:install': 'quits SkynetOS and runs the installer',
  'settings:setPlan': 'overwrites the plan and token budget in settings.json; not on Ctrl+Z',
  'models:setFableReset': 'CLEAR only: forgets the restart time he typed; a setting, so Ctrl+Z does not restore it',
  'away:sleepNow': 'grants authority (at PLAN or WORK only): an unattended JARVIS Prime starts at once; at VISUAL it is a sleep screen and does not ask',
  'away:setMode': 'grants authority (toward PLAN or WORK only): the idle timer then starts an unattended agent; a stricter mode, and the minutes and model he typed, do not ask',
  'app:setAutostart': 'grants authority (ON): SkynetOS builds and starts itself at every sign-in; OFF discards the Run value, which may name another copy; not on Ctrl+Z',
  'voice:setEnabled': 'grants authority (ON only): opens a microphone; OFF is the hard mute and is never held up',
  'profile:record': 'opens the microphone and writes a wav into the profile (the JARVIS window: inert while armed)',
  'dictate:toggle': 'START only: opens the microphone and types into whatever has focus; stopping is never held up (the JARVIS window: inert while armed)',
  'desktop:setEnabled': 'grants authority (ON only): the one switch for moving anything on the desktop (the JARVIS window: inert while armed)',
  'desktop:recordStart': "starts a recording of the whole PC's mouse and keyboard (the JARVIS window: inert while armed)",
  'console:voice': "STOP only: a sentence that stops an agent ends its embedded session mid-task; show, status, start and tell are a sentence's and do not ask"
} as const satisfies Partial<Record<Channel, string>>;

/**
 * Changes something and does NOT ask: it opens, starts, adds or stops, and a pinch does it exactly
 * as a mouse click does. Channel, and why it is not gated.
 */
export const ARMED_DOES_NOT_ASK = {
  'node:open': 'opening a node is what a click is for; main still confirms outside the dev roots and for executables',
  'session:start': 'launching a session is what an agent chip is for; main confirms outside the dev roots and when elevated',
  'service:start': 'starting is not destroying, and stopping it again asks',
  'terminal:open': 'opens a terminal; the admin one is always confirmed in main',
  'jarvis:summon': 'starts a session, as session:start',
  'explorer:open': 'opens a file; main confirms what runs code or lies outside the dev roots',
  'prompt:send': 'sends what he typed with the keyboard',
  'prompt:build': 'starts a session from what he typed',
  'task:runNow': 'starts a scheduled task now',
  'desktop:actionRun': 'the JARVIS window: Play replays an action he saved, and runs only with DESK on',
  // The board's edits: every one is on Ctrl+Z.
  'command:apply': 'every board edit goes through the bus and is on Ctrl+Z; a destructive command already asks in the confirmation window',
  'command:undo': 'it is its own undo: redo takes it back',
  'command:redo': 'it is its own undo: undo takes it back',
  'node:add': 'adds an unbound node through the bus; Ctrl+Z takes it back',
  'node:paste': 'pastes copied nodes as one command; Ctrl+Z takes it back',
  'ingest:create': 'places a node for a dropped file through the bus; Ctrl+Z takes it back',
  // Opens something.
  'pick:target': 'opens a file dialog; what is picked fills a field he still commits, on Ctrl+Z',
  'prompt:pickFiles': 'opens a file dialog; the files are attached to a prompt he still has to send',
  'drag:startFile': 'a drag-out: a pinch-drag carries the file as a mouse drag does, and the receiver decides what to do with it',
  'explorer:drag': 'a drag-out of one file in an explorer node, as drag:startFile',
  'update:check': 'asks the release feed for a newer build; installing it asks',
  'remote:tailscaleServe': 'main always asks in the confirmation window before it publishes anything',
  'link:show': 'brings a window of this machine forward; nothing is started or changed',
  'avatar:setEnabled': 'opens or closes the face windows; tick it back',
  'avatar:preview': 'opens or closes the face preview window',
  'hologram:setEnabled': 'opens or closes the JARVIS window; tick it back',
  'hologram:open': 'opens the JARVIS window, or brings it to the front',
  'gesture:train': 'opens the training wizard, a window a hand cannot press; nothing is recorded before its START',
  'gesture:setEnabled': 'the old in-app webcam gestures: starts or stops the cameras that drive the board, with their monitor on screen',
  // Saves what he typed, or a choice he can make again.
  'settings:addUsageReadings': 'appends the readings he typed to the weekly pools; it overwrites nothing and scales two bars',
  'gesture:saveGesture': 'adds, renames or switches a gesture; its examples are never touched and the name and words are typed',
  'voice:typed': 'sends the sentence he typed, down the path a spoken one takes',
  'profile:create': 'creates an empty voice profile under a name he typed',
  'profile:setText': 'saves the transcript he typed for one line',
  'profile:play': 'plays a recorded line back',
  'desktop:actionSave': 'keeps a recording under a name he typed; it replaces nothing',
  'speech:setEnabled': 'switches his spoken replies on or off: a loudspeaker, not a microphone',
  'speech:setBackend': 'chooses what he speaks with; choose again to go back',
  'speech:setVoice': 'chooses the Windows voice; choose again to go back',
  'speech:say': 'says one line aloud in his voice; it opens nothing',
  // A stop is never held up.
  'away:wake': 'wakes it and stops its agent: any input does this by design, and it must never wait on a question',
  'turn:stop': 'STOP (Esc): halts the desktop and the speech; a stop is never held up',
  'desktop:halt': 'stops the running plan at once; a stop is never held up',
  'desktop:recordStop': 'stops a recording; a stop is never held up',
  'speech:stop': 'stops speaking; a stop is never held up',
  'hologram:shutdown': 'closes the JARVIS window, the microphone and the speech: the off direction',
  'gestureOs:pause': 'lets go of everything and stops driving: the safe direction, always allowed',
  // Gesture control itself: while a pinch can press, none of these can hand it anything more.
  'gestureOs:setEnabled': 'while armed the switch can only go OFF, which lets go of everything first; ON never arms (S2)',
  'gestureOs:resume': 'arms from PAUSED only: while a pinch can press there is nothing left for it to arm',
  'gestureOs:check': 'runs the systems check; it drives nothing',
  // Only a sentence reaches these (actOnIntent), spoken or typed: a pinch has no words.
  'converse:ask': 'a sentence gets a spoken reply; the model behind it can call nothing',
  'desktop:run': 'a sentence runs a plan, step by step, under the DESK switch and the halt',
  'desktop:plan': 'a sentence is planned, read back, then run under the DESK switch and the halt',
  'hologram:control': 'presses a control in the JARVIS window for a sentence or the palette; that window keeps its own gates',
  'hologram:runAction': 'a sentence replays an action he saved, under the DESK switch; as Play',
  'hologram:split': 'a sentence puts a terminal and the JARVIS window side by side; it writes nothing',
  'dictate:setTarget': 'a sentence aims dictation at a named window, under the DESK switch',
  // The Workbench (the JARVIS window alone, and only while its globe is inside: hands are then the globe's, never armed).
  'hologram:deed': "a deed from inside the globe opens, shows or starts (a terminal's tab, an editor, Explorer, the board's node, a service), as node:open and service:start do, and none stops, deletes, discards or grants; a brief is a sentence's alone, which main refuses from a hand or a click, binds to words the microphone heard, and types only into a session at rest"
} as const satisfies Partial<Record<Channel, string>>;

/**
 * What an exempt channel is, the word each reason below starts with:
 *
 *   read       answers a question and writes nothing a hand could lose
 *   view       changes only what is on screen: a window's size, place or layout, or which thing is shown
 *   page       the page's own housekeeping, sent by no control
 *   key        main takes it only from a hand on the real keyboard or mouse
 *   gate       the confirmation itself
 *   elsewhere  no control in the board or the JARVIS window calls it: another window's own channel
 *              (every other SkynetOS window is unpressable by a hand, main's `agent-surface`) or an
 *              agent's. The test holds each to that: one that gains a caller here fails until it is decided.
 *              The console window's own are here (docs/12): "would ask" marks the ones that destroy or
 *              grant authority, and so need a gate before a hand is ever allowed to press that window.
 */
export const ARMED_EXEMPT_KINDS = ['read', 'view', 'page', 'key', 'gate', 'elsewhere'] as const;

/** Outside the rule on purpose. Channel, then its kind and why. */
export const ARMED_EXEMPT = {
  'board:load': 'read: the board file as it stands',
  'board:loadRoom': "read: a room's board file as it stands",
  'board:list': 'read: which boards there are',
  'display:info': 'read: the screen this window is on',
  'app:version': 'read: the version numbers',
  'update:status': 'read: whether an update is known or ready',
  'app:autostart': 'read: what Windows will start at sign-in',
  'settings:read': 'read: the settings as a window may see them',
  'window:state': "read: the board window's frame",
  'target:resolveNode': 'read: whether one node points at something real',
  'target:resolveBoard': 'read: the same, for every node of a board',
  'target:verify': 'read: checks a value he is typing, before it is committed',
  'mosaic:forNode': "read: a node's image, dithered",
  'mosaic:boardTile': "read: a room's background tile",
  'usage:summary': 'read: Claude usage, off the conversation files',
  'usage:routes': 'read: the same usage, per node',
  'hardware:snapshot': "read: the machine's own readings",
  'models:status': 'read: which model a launch gets',
  'away:status': 'read: the away mode and its level',
  'prompt:describeFiles': 'read: the names and sizes of files he attached',
  'mailbox:list': 'read: the mail on one side',
  'artifact:resolve': "read: one node's build artifact",
  'artifact:resolveBoard': "read: every node's build artifact",
  'explorer:list': 'read: one folder under an explorer node',
  'ingest:classify': 'read: what a dropped path would become',
  'avatar:frames': "read: the face's frames, validated",
  'avatar:status': 'read: whether face windows are on',
  'task:status': "read: a scheduled task's next run and last result",
  'finance:status': 'read: the finance report, or why there is none',
  'schedule:calendar': 'read: the merged calendar',
  'node:visits': 'read: how often each node was opened',
  'session:list': 'read: the running sessions',
  'session:resumeCommand': "read: a node's resume command, for the clipboard",
  'service:list': 'read: the running services',
  'service:tail': "read: a service's last lines",
  'phantom:list': "read: a board's recommendations",
  'command:history': 'read: what Ctrl+Z and Ctrl+Y would do',
  'remote:status': 'read: the REMOTE panel in one answer',
  'link:status': 'read: the LINK panel in one answer',
  'gesture:status': "read: manual control's state",
  'gesture:library': 'read: the trained gestures',
  'gesture:analysis': 'read: accuracy over the recorded examples',
  'gesture:health': 'read: the audit of the catalogue',
  'gesture:calibration': 'read: how the cameras are aimed',
  'voice:status': "read: voice control's state",
  'turn:state': 'read: the turn as it stands',
  'hologram:status': "read: the JARVIS window's state",
  'speech:status': "read: the speech engine's state",
  'profile:list': 'read: the voice profiles there are',
  'profile:read': 'read: one voice profile and its lines',
  'desktop:status': "read: desktop control's state",
  'desktop:windows': 'read: the windows that are open',
  'desktop:apps': 'read: the programs that are installed',
  'desktop:recordStatus': 'read: whether an action is being recorded',
  'desktop:actionList': 'read: the actions he has saved',
  'dictate:status': "read: dictation's state",
  'gestureOs:status': "read: gesture control's whole state",
  'console:roster': 'read: every agent on every board, and whether its folder resolves on this machine',
  'console:status': 'read: what each embedded session is doing',
  'console:buffer': "read: a session's recent terminal output",
  'console:env': "read: whether SkynetOS is elevated, the machine's name, whether gh is there",
  'console:prefs': "read: the main agent, each agent's choices, the group chats",
  'console:feed': "read: a session's conversation as the hooks told it",
  'console:ci': "read: an agent's pull requests and workflow runs, through gh",
  'console:vault': "read: the notes and links of an agent's Obsidian vault, and how often each was opened",
  'vault:matrix': "read: the notes and links of the focused agent's, repo's or vault's markdown, and how often each was read or opened",
  'console:groupFeed': "read: a group chat's posts",
  'console:candidates': 'read: the folders under a dev root that have no agent yet',
  'console:loadout': 'read: the kit as one agent sees it',
  'console:browse': 'read: one level of the folder picker, names only',
  'console:requests': 'read: what agents have asked him for and he has not answered',

  'settings:setUiScale': 'view: the size the chrome is drawn at; four choices, choose again to go back',
  'window:maximize': "view: the board window's frame, maximised or restored",
  'window:minimize': 'view: the board window, to the taskbar',
  'hologram:minimize': 'view: the JARVIS window, to the taskbar; hidden while armed, main pauses the hands',
  'hologram:close': 'view: closes the JARVIS window; voice keeps running, VOICE reopens it, and armed hands are paused',
  'hologram:setDesk': 'view: the JARVIS window laid out on monitor one, or back; DESK ON itself is desktop:setEnabled, which asks',
  'hologram:setSize': 'view: the size of the JARVIS window',
  'hologram:setWorkbench': 'view: the JARVIS window filling one display for the Workbench, or back; it opens and grants nothing',
  'hologram:setSessionFilter': 'view: which session the globe shows',
  'console:resize': "view: the size of a session's terminal, set by the window that shows it",
  'console:seen': 'view: he looked at this tab, so its DONE or NEEDS YOU is no longer marked unread',
  'console:showBoard': 'view: shows the board window, which starts hidden behind the console',

  'board:context': 'page: tells main what is on screen, for the conversation; nothing is written',
  'watch:board': 'page: follows the files of the room in view',
  'avatar:watchNodes': 'page: follows the animated faces in view',
  'turn:report': 'page: the board says a turn it owns has ended',
  'hologram:tick': "page: the Workbench saying one of its own hand's events happened, so the wrist may tick; no control sends it, it opens, writes and grants nothing, and main sends nothing while the desktop has the hands",

  'gestureOs:rearm': 'key: main takes it only within a second of a hand moving the real mouse; never from a gesture (S3)',

  'command:confirmDestructive': 'gate: the confirmation window itself, the one surface a gesture cannot press (S6)',

  'phantom:propose': "elsewhere: an agent's sketch of a recommendation; no control sends one",
  'vision:report': 'elsewhere: the vision window reporting in; main refuses every other sender',
  'vision:events': 'elsewhere: the vision window only; main refuses every other sender',
  'gesture:addSample': "elsewhere: the training wizard's own window",
  'gesture:resetSamples': "elsewhere: the training wizard's own window",
  'gesture:dropSample': "elsewhere: the training wizard's own window",
  'gesture:setFrames': "elsewhere: the training wizard's own window",
  'gesture:setMode': "elsewhere: the training wizard's own window",
  'gesture:setTravel': "elsewhere: the training wizard's own window",
  'gesture:tune': "elsewhere: the training wizard's own window",
  'gesture:saveCalibration': "elsewhere: the training wizard's own window",
  'voice:captured': 'elsewhere: the capture window only: one heard sentence',
  'voice:levels': 'elsewhere: the capture window only: microphone levels',
  'voice:mic': 'elsewhere: the capture window only: its tracks open and closed',
  'confirm:answer': "elsewhere: the confirmation window's own button, which a gesture cannot press (S6)",

  'console:start': "elsewhere: the console window's own: starts an agent in its tab, or hands a running one a task; starting, as session:start",
  'console:send': "elsewhere: the console window's own: a prompt he typed, into an agent's session; typed, as prompt:send",
  'console:write': "elsewhere: the console window's own: keys into an agent's terminal, the answer strip's ACCEPT among them; would ask (grants authority)",
  'console:restart': "elsewhere: the console window's own: ends an agent's session and starts it again on the same conversation; would ask (destroys)",
  'console:answerRequest': "elsewhere: the console window's own: grants or declines what an agent asked for; would ask (grants authority)",
  'console:setFolders': "elsewhere: the console window's own: where an agent works on this machine, and the extra folders it may use; would ask (grants authority)",
  'console:groupRemove': "elsewhere: the console window's own: takes a group chat off the console (its posts stay on disk); would ask (discards)",
  'console:groupPost': "elsewhere: the console window's own: his typed message to every member of a group chat, starting those not running",
  'console:groupSave': "elsewhere: the console window's own: makes or edits a group chat under a name he typed",
  'console:choose': "elsewhere: the console window's own: a model, an effort or a kit switch for one agent; choose again to go back",
  'console:setMain': "elsewhere: the console window's own: which agent is drawn as the main one; choose again to go back",
  'console:addAgent': "elsewhere: the console window's own: a new agent node on the root board, through the bus; Ctrl+Z there takes it back",
  'console:upload': "elsewhere: the console window's own: a piece of a file he attached, kept under userData; nothing is overwritten or run",
  'console:openUrl': "elsewhere: the console window's own: a github.com page in the PC's browser; main refuses every other sender",
  'console:jarvis': "elsewhere: the console window's own: reads JARVIS Voice's conversation for its read-only pane; main refuses every other sender, and no device has it",
  'console:vaultLinksPlan': "elsewhere: the console window's own: a dry run of linking a vault's notes, kept under userData; nothing in the vault is written",
  'console:vaultLinksApply': "elsewhere: the console window's own: writes a previewed linking run into his notes only after the themed question; each original kept for the undo",
  'console:vaultLinksUndo': "elsewhere: the console window's own: puts back the last linking run after the themed question, only where nothing changed since",
  'agent:send': "elsewhere: an agent's door (skynet-comms, over the pipe); main refuses every window that calls it",
  'agent:roster': "elsewhere: an agent's door (skynet-comms, over the pipe); main refuses every window that calls it",
  'group:read': "elsewhere: an agent's door (skynet-comms, over the pipe); main refuses every window that calls it",
  'agent:request': "elsewhere: an agent's door (skynet-comms, over the pipe): it asks and grants nothing; main refuses every window"
} as const satisfies Partial<Record<Channel, string>>;

/** Every channel some list has decided. */
export type ArmedDecided = keyof typeof ARMED_ASKS | keyof typeof ARMED_DOES_NOT_ASK | keyof typeof ARMED_EXEMPT;

type Nothing<T extends never> = T;
/**
 * The policy is total. A channel added to `SkynetApi` and to none of the three lists is a type
 * error on this line, naming the channel: decide which side it is on, and write down why.
 */
export type EveryChannelIsDecided = Nothing<Exclude<Channel, ArmedDecided>>;

type Say = (level: 'ok' | 'warn' | 'fault', text: string) => void;

/**
 * This page is on a paired device (src/renderer/remote/shim.ts marks the document). A pinch presses
 * this PC's desktop; a phone's glass is out of its reach, so there is nothing here for the gate to
 * guard. And it must not guard by accident: a paired device may not read `gestureOs:status` and
 * cannot raise a confirmation (main answers CONFIRM ON THE DESKTOP, docs/08), so until 2026-11-30
 * "not knowable is treated as yes" refused every gated control on a phone, armed or not, including
 * the one a phone most needs: stopping a session. Main's own rules for a paired device are
 * unchanged: what needs a confirmation is still refused there.
 *
 * The same page opened in a browser ON this PC is, to a hand, one more desktop application it can
 * click, like any other: arming hands on the desktop accepts that (docs/13 § Safety).
 */
function onPairedDevice(): boolean {
  const doc = (globalThis as { document?: { documentElement?: { dataset?: Record<string, string | undefined> } } }).document;
  return doc?.documentElement?.dataset?.['remote'] === '1';
}

/** Can a pinch press something right now? One status read. Not knowable is treated as yes. */
export async function handsArmed(): Promise<boolean> {
  if (onPairedDevice()) return false;
  const api = window.skynet as unknown as Record<string, unknown>;
  // A copy with no gesture control at all (a window opened by an older build) has no hands to arm.
  if (typeof api['gestureOs:status'] !== 'function') return false;
  try {
    return pinchCanPress(await window.skynet['gestureOs:status']());
  } catch {
    return true;
  }
}

/**
 * True when the action may go ahead: at once when hands are not armed, and after a yes in the
 * confirmation window when they are. `what` is the question ("Kill this session?"), `detail` what
 * will happen. A no, or a confirmation that could not be asked, is a no, and is said.
 */
export async function confirmIfArmed(what: string, detail: string, say?: Say): Promise<boolean> {
  if (!(await handsArmed())) return true;
  try {
    const yes = await window.skynet['command:confirmDestructive'](what, `${detail}\n\n${ARMED_CONFIRM_WHY}`);
    if (yes !== true) say?.('warn', 'cancelled: hands are armed, and that needed a yes');
    return yes === true;
  } catch (err) {
    say?.('fault', `NOT DONE — hands are armed and the confirmation could not be asked: ${(err as Error).message}`);
    return false;
  }
}
