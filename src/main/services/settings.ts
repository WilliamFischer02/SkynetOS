import { LINK_DEFAULTS, normaliseLinkSettings, type LinkSettings } from '@shared/link.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import { isPlanId, type PlanId } from '@shared/plans.js';
import { DEFAULT_AWAY_MINUTES, clampAwayMinutes, isAwayMode, type AwayMode } from '@shared/presence.js';
import { AWAY_DEFAULT_MODEL } from '@shared/away.js';
import { DEFAULT_VOICE, type VoiceSettings } from '@shared/voice.js';
import { DEFAULT_VISION, type VisionSettings } from '@shared/vision.js';
import type { GestureSettings } from '@shared/gesture-os-status.js';
import { DEFAULT_HOLOGRAM, clampHologramSize, type HologramSettings, type HologramSize } from '@shared/hologram.js';
import { checkWorkbenchSound, type WorkbenchSoundChange } from '@shared/workbench-layout.js';
import { DEFAULT_SPEECH, type SpeechSettings } from '@shared/speech.js';
import { DEFAULT_CONVERSE, type ConverseSettings } from '@shared/converse.js';
import { DEFAULT_DESKTOP, type DesktopSettings } from '@shared/desktop.js';
import { REMOTE_DEFAULT_PORT } from '@shared/remote.js';
import { DEFAULT_TRAY, normaliseTraySettings, type TraySettings } from '@shared/tray.js';
import { normalisePath } from '@shared/usage.js';
import {
  DEFAULT_WEEKLY_USAGE,
  appendReading,
  sanitizeWeeklyUsage,
  type PoolId,
  type WeeklyUsageSettings
} from '@shared/usage-week.js';
import { clampUiScale, type UiScaleSetting } from '@shared/ui-scale.js';
import { DEFAULT_SCHEDULE, normaliseScheduleSettings, type ScheduleSettings } from '@shared/ics.js';
import { homeRoot } from './home.js';

/**
 * Settings live in %APPDATA%/SkynetOS/settings.json.
 *
 * docs/07-SECURITY.md: "Modify settings, allowlists, or elevation policy — Never. Settings are
 * user-only." So this module is deliberately not reachable from the MCP surface, and there is no
 * `settings:write` IPC channel. Editing settings means editing the file. That is the point: the
 * thing that decides what an agent is allowed to touch is not itself agent-writable.
 */

export interface Settings {
  /** Paths under which a target activates without confirmation. docs/07 §Path policy. */
  devRoots: string[];
  /** Ask before launching any file.exe, regardless of its own confirmBeforeLaunch. */
  confirmAllLaunches: boolean;
  /** Drop idle animation, packets and shimmer. State is then conveyed by LED colour alone. */
  reducedMotion: boolean;
  /** Hide full paths, suppress toast contents, blank the claude.ai webview. docs/07 §Streaming. */
  streamMode: boolean;
  /** How many board mutations to keep undoable. */
  undoDepth: number;
  /** Days to keep board/.snapshots/. */
  snapshotRetentionDays: number;
  /**
   * Whether a mailbox message carrying `run:` may start a session on its own.
   *
   * On by default, because it is the feature — the Face asking the Hands to do something and the
   * Hands doing it is the whole point of there being two halves. Off is here because "an agent
   * started a terminal while I was away" is a thing a person is entitled to switch off without
   * arguing with anyone, and because it must be switchable from a text file rather than from
   * inside the app: there is no settings:write channel, by design. See docs/07 and
   * services/mail-dispatch.ts.
   */
  autoRunMail: boolean;

  /**
   * The rolling window the usage meter reports over, in hours. 5 matches the shape of Claude's
   * own rate-limit window and is short enough that "tokens per hour" describes what you are
   * doing now rather than what you did on Tuesday.
   */
  usageWindowHours: number;

  /**
   * Which Claude plan this account is on: `free`, `pro`, `max-5x`, `max-20x`, `custom`.
   *
   * SkynetOS cannot ask — nothing local reports it. Naming the plan here supplies the published
   * multiplier (Max 20x is twenty times Pro), which is applied to a baseline calibrated from this
   * machine's own history. See packages/shared/plans.ts for exactly what that calibration was.
   *
   * The resulting budget is an ESTIMATE and is labelled as one everywhere it is shown.
   */
  plan: PlanId | null;

  /**
   * Weighted tokens you consider one window's worth. Overrides `plan` completely.
   *
   * There is no file on this disk and no local API that says how much of a subscription is left,
   * so SkynetOS cannot know it. Prime directive 1 forbids inventing it: with both this and `plan`
   * unset, the meter shows the real rate and says SET A BUDGET where the allowance would go,
   * rather than printing a confident fiction. A number here always wins over a plan estimate — a
   * measurement should never argue with an instruction. Weighted means cache reads count at a
   * tenth; see packages/shared/usage.ts.
   */
  tokenBudget: number | null;

  /**
   * Whether SkynetOS picks the model for every session it launches: Fable 5.1 at high effort while
   * Fable is available, Opus 5 at xhigh while it is out of usage. See
   * services/model-availability.ts. Off means every session opens on Claude Code's own default.
   * A node's explicit `model` wins either way. SkynetOS never edits ~/.claude/settings.json: the
   * choice travels as `--model` and `--effort` on each launch.
   */
  autoModel: boolean;

  /**
   * When Fable comes back, as an ISO instant, typed in the usage meter. The CLI shows the restart
   * time ("resets 8pm Monday") but does not always write it to disk, and SkynetOS will not guess
   * it. Used only while it is later than the refusal it answers, so a time left over from an
   * earlier outage decides nothing.
   */
  fableResetsAt: string | null;

  /**
   * The weekly pools (packages/shared/usage-week.ts). `usage.weeklyAnchor` is when both reset:
   * Monday 20:00 America/Denver by default, William's account. `usage.pools` holds the percentages
   * he typed from claude.ai/usage, `all` (every model) and `top` (Fable), the last 20 of each.
   *
   * The readings are appended by the CALIBRATE dialog through `addWeeklyReadings`, the one writer;
   * the anchor is file-only. Neither grants anything: they scale two bars on a meter.
   */
  usage: WeeklyUsageSettings;

  /**
   * Away (sleep) mode: what happens after `awayAfterMinutes` with no input, no agent activity and
   * no board commands. `off`: nothing. `visual`: the sleep screen only. `plan` (default): a headless
   * JARVIS Prime roadmaps across the projects, writing only the codex and docs/06. `work`: plan, plus
   * up to two low-resource sessions on existing agent nodes. See packages/shared/away.ts.
   *
   * `work` is FILE-ONLY: the in-app control can set every level except the one that starts
   * sessions on its own, which is the kind of grant docs/07 keeps out of any write channel.
   */
  awayMode: AwayMode;
  awayAfterMinutes: number;
  /** The model the away run uses. Default Sonnet: cheap enough to spend while William is away. */
  awayModel: string;

  /**
   * JARVIS face windows beside the web Face and JARVIS Prime terminals (services/avatar-window.ts).
   * A view preference, but main is the one that opens the windows, so it lives here, written only
   * through the user-only `avatar:setEnabled`. It grants nothing and allows no path.
   */
  avatarWindows: boolean;

  /**
   * Remote devices (docs/08-REMOTE.md). OFF by default. Turned on only from the desktop's REMOTE
   * panel (a user-only channel): never by an agent, never by a paired device. The server binds
   * 127.0.0.1 whatever this says; `remoteAllowedHosts` adds Host names beyond localhost and
   * `*.ts.net` (a reverse proxy of your own, say), and is file-only.
   */
  remoteEnabled: boolean;
  remotePort: number;
  remoteAllowedHosts: string[];

  /**
   * Voice control and manual (gesture) control. BOTH OFF by default, and both switched on only
   * from the desktop by William — `gesture:setEnabled` and the voice switch are user-only channels,
   * in neither AGENT_METHODS nor REMOTE_METHODS. An agent that could turn either on would be
   * opening a microphone or a camera in his room.
   *
   * Their engine paths point outside the repo (whisper is ~700 MB, the hand model 7.8 MB, and the
   * repo is public), so they are per-machine like `boot.vbs` and are never committed.
   */
  voice: VoiceSettings;
  /**
   * The same block holds two things. `VisionSettings` is the 2026-09-12 webcam engine that drives
   * the board. `GestureSettings` (`gesture.os`, `gesture.daemon`, `gesture.watch`; docs/13) is the
   * depth camera driving the Windows desktop: `gesture.os.enabled` is its ONE switch, off by
   * default, written only by `setGestureOsEnabled` below (the user-only `gestureOs:setEnabled` and
   * the tray), or by hand in the file. Nothing in it has a default here: it is read through
   * `gestureOsConfig` (packages/shared/gesture-os-settings.ts), which checks every field.
   */
  gesture: VisionSettings & GestureSettings;

  /**
   * JARVIS Voice (docs/11-JARVIS-VOICE.md): the hologram window, speech playback and desktop
   * control. Each block has ONE switch written by its own user-only channel (`hologram:setEnabled`,
   * `speech:setEnabled`, `desktop:setEnabled`); everything else in them is file-only. Desktop
   * control is OFF by default and is the only one of the three that can move anything: with it
   * on, a spoken or typed sentence can launch a Start Menu program, place its window and move the
   * mouse. Still user-only, still never an agent's to switch.
   */
  hologram: HologramSettings;
  speech: SpeechSettings;
  /** JARVIS answering unrecognised sentences out loud (docs/11 § Conversation). File-only. */
  converse: ConverseSettings;
  desktop: DesktopSettings;

  /**
   * The tray icon (packages/shared/tray.ts, services/tray.ts). `minimizeToTray`, default false:
   * minimising the board hides it and the tray icon brings it back. File-only; no channel writes it.
   */
  tray: TraySettings;

  /**
   * The console (docs/12-CONSOLE.md). `primary`, default true: the console is the window that opens
   * and the board waits hidden behind it. False restores the old arrangement, the board alone.
   * File-only; no channel writes it.
   */
  console: { primary: boolean };

  /**
   * Where an INSTALLED SkynetOS keeps its boards and codex. Null means: the repo the build was
   * made from if it is on this machine, else `%USERPROFILE%/SkynetOS`. Ignored by a dev build,
   * whose home is the repo it runs from. File-only, like `devRoots`: the home is a trusted root,
   * so no channel may move it. See packages/shared/home.ts.
   */
  home: string | null;

  /**
   * The chrome's scale (packages/shared/ui-scale.ts): `auto` follows the OS scale factor, as it
   * always did; 1, 2 or 3 fixes it. Written by the LOOK panel's SYSTEM section and the palette's
   * "UI scale", through the user-only `settings:setUiScale`. The board's pixel zoom is separate.
   */
  uiScale: UiScaleSetting;

  /**
   * ScheduleOS's calendar pane (services/schedule-feed.ts). `icsUrls`: private iCal feeds merged
   * into schedule/calendar.json, fetched every 10 minutes. FILE ONLY, set by hand: a private iCal
   * URL is a credential, so no channel writes it, it is never logged, and it never reaches board
   * JSON or the repo (docs/07 § ScheduleOS). Default none.
   */
  schedule: ScheduleSettings;

  /**
   * The link (docs/15-LINK.md; packages/shared/link.ts): whether THIS machine is a satellite (the
   * laptop, the moon), the PC's tailnet address it dials, and whether it keeps its WSL runner
   * awake. Per machine, like everything here. A PC needs nothing set: it is the primary because a
   * satellite paired with it. Written by the user-only `link:set` and by hand; no agent and no
   * device can turn a machine into a satellite or point one somewhere else.
   */
  link: LinkSettings;
}

/**
 * `%LOCALAPPDATA%`, where the voice and vision engines are installed by the tools in `tools/`.
 * Not `app.getPath`: this module is also loaded outside Electron (target-resolver.ts runs under
 * vite-node for `npm run face:bake`), where `app` is absent.
 */
function localAppData(): string {
  const fromEnv = process.env['LOCALAPPDATA'];
  if (fromEnv) return fromEnv;
  const home = homedir();
  return home ? join(home, 'AppData', 'Local') : '';
}

const DEFAULTS: Settings = {
  devRoots: ['C:/dev'],
  confirmAllLaunches: false,
  reducedMotion: false,
  streamMode: false,
  undoDepth: 200,
  snapshotRetentionDays: 30,
  autoRunMail: true,
  usageWindowHours: 5,
  plan: null,
  tokenBudget: null,
  autoModel: true,
  fableResetsAt: null,
  usage: { weeklyAnchor: { ...DEFAULT_WEEKLY_USAGE.weeklyAnchor }, pools: { all: [], top: [] } },
  awayMode: 'plan',
  awayAfterMinutes: DEFAULT_AWAY_MINUTES,
  awayModel: AWAY_DEFAULT_MODEL,
  avatarWindows: true,
  remoteEnabled: false,
  remotePort: REMOTE_DEFAULT_PORT,
  remoteAllowedHosts: [],
  home: null,
  uiScale: 'auto',
  schedule: { icsUrls: [...DEFAULT_SCHEDULE.icsUrls] },
  // The install locations tools/ downloads into. Empty if LOCALAPPDATA is somehow unset, which the
  // readiness checks in @shared/voice.ts and @shared/vision.ts then report as "not installed".
  voice: {
    ...DEFAULT_VOICE,
    exe: localAppData() ? join(localAppData(), 'SkynetOS', 'voice', 'cuda', 'Release', 'whisper-stream.exe') : '',
    model: localAppData() ? join(localAppData(), 'SkynetOS', 'voice', 'models', 'ggml-base.en.bin') : '',
    server: localAppData() ? join(localAppData(), 'SkynetOS', 'voice', 'cuda', 'Release', 'whisper-server.exe') : '',
    serverModel: localAppData() ? join(localAppData(), 'SkynetOS', 'voice', 'models', 'ggml-large-v3-turbo-q5_0.bin') : ''
  },
  gesture: {
    ...DEFAULT_VISION,
    model: localAppData() ? join(localAppData(), 'SkynetOS', 'vision', 'hand_landmarker.task') : '',
    gestureModel: localAppData() ? join(localAppData(), 'SkynetOS', 'vision', 'gesture_recognizer.task') : ''
  },
  hologram: { ...DEFAULT_HOLOGRAM },
  speech: { ...DEFAULT_SPEECH },
  converse: { ...DEFAULT_CONVERSE },
  desktop: { ...DEFAULT_DESKTOP },
  tray: { ...DEFAULT_TRAY },
  console: { primary: true },
  link: { ...LINK_DEFAULTS }
};

let cached: Settings | null = null;

/**
 * Electron's userData inside the app, and the same folder by its Windows name outside it.
 *
 * `npm run face:bake` resolves every board target through target-resolver.ts, which asks
 * `trustedRoots()`, which asks this, with no Electron in the process. `%APPDATA%/SkynetOS` is
 * what userData is for a productName of SkynetOS, so it reads the real file rather than a guess.
 */
function userDataDir(): string {
  if (app) return app.getPath('userData');
  return join(process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'SkynetOS');
}

function settingsFile(): string {
  return join(userDataDir(), 'settings.json');
}

export function getSettings(): Settings {
  if (cached) return cached;
  const file = settingsFile();
  if (!existsSync(file)) {
    // Outside the app this is read-only: a build tool has no business creating the user's
    // settings file, and the defaults are the same answer the app would write.
    if (!app) return { ...DEFAULTS };
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(file, JSON.stringify(DEFAULTS, null, 2));
    console.log(`[settings] wrote defaults to ${file}`);
    cached = { ...DEFAULTS };
    return cached;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>;
    // Merge over defaults so a hand-edited file missing a key still works. The two nested blocks
    // are merged a level deeper for the same reason: `"gesture": { "enabled": true }` in the file
    // must not wipe out the model path it says nothing about.
    cached = {
      ...DEFAULTS,
      ...parsed,
      voice: { ...DEFAULTS.voice, ...(parsed.voice ?? {}) },
      gesture: { ...DEFAULTS.gesture, ...(parsed.gesture ?? {}) },
      hologram: { ...DEFAULTS.hologram, ...(parsed.hologram ?? {}) },
      speech: { ...DEFAULTS.speech, ...(parsed.speech ?? {}) },
      converse: { ...DEFAULTS.converse, ...(parsed.converse ?? {}) },
      desktop: { ...DEFAULTS.desktop, ...(parsed.desktop ?? {}) },
      tray: normaliseTraySettings(parsed.tray),
      // Anything but a literal `false` is the default: a typo must not bring the old window back.
      console: { primary: parsed.console?.primary !== false },
      // Checked field by field rather than merged: a hand-edited reading that does not parse is
      // dropped, and an unusable anchor field falls back to Monday 20:00 Denver's.
      usage: sanitizeWeeklyUsage(parsed.usage),
      // "auto", 1, 2 or 3; a hand-typed 4, "big" or 1.5 is `auto` rather than a broken chrome.
      uiScale: clampUiScale(parsed.uiScale),
      // Only https (or webcal, read as https) survives; anything else is dropped, never fetched.
      schedule: normaliseScheduleSettings(parsed.schedule),
      // A satellite only with a tailnet (or loopback) address to dial; anything else is a solo machine.
      link: normaliseLinkSettings(parsed.link)
    };
    // A hand-edited plan is free text until it is checked. An unrecognised one becomes null,
    // which means "no budget" — better than silently metering against the wrong ceiling.
    if (cached.plan !== null && !(typeof cached.plan === 'string' && isPlanId(cached.plan))) {
      console.warn(`[settings] unknown plan "${String(cached.plan)}" — ignoring it. Use one of: free, pro, max-5x, max-20x, custom`);
      cached.plan = null;
    }
  } catch (err) {
    console.error(`[settings] ${file} is malformed (${(err as Error).message}) — using defaults`);
    cached = { ...DEFAULTS };
  }
  return cached;
}

/**
 * Write the two usage-metering settings, and ONLY those two.
 *
 * docs/07: "Modify settings, allowlists, or elevation policy — Never. Settings are user-only." That
 * rule exists so the thing deciding what an agent may touch is not itself agent-writable, and it
 * is why there has never been a `settings:write` channel.
 *
 * This does not weaken it. `plan` and `tokenBudget` decide how a meter is SCALED. They grant no
 * access, allow no path, and elevate nothing — every field that does (devRoots,
 * confirmAllLaunches) is untouched here and remains editable only by opening the file. A general
 * settings writer would have been the wrong shape; this is a control for one display preference
 * that a user should not have to edit JSON to set.
 */
export function setUsagePlan(plan: PlanId | null, tokenBudget: number | null): { ok: boolean; error?: string } {
  const current = getSettings();
  const next: Settings = {
    ...current,
    plan: plan !== null && isPlanId(plan) ? plan : null,
    tokenBudget: tokenBudget !== null && Number.isFinite(tokenBudget) && tokenBudget > 0
      ? Math.round(tokenBudget)
      : null
  };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/**
 * Write Fable's restart time, and ONLY that.
 *
 * The same reasoning as `setUsagePlan`: it grants no access, allows no path and elevates nothing.
 * It decides which of two models a launch asks for, and when the countdown ends. It is a
 * user-only channel, not in AGENT_METHODS, so no agent can move Fable's restart to keep itself on
 * a model. Null clears it.
 */
export function setFableResetsAt(iso: string | null): { ok: boolean; error?: string } {
  const at = iso === null ? null : Date.parse(iso);
  if (at !== null && !Number.isFinite(at)) return { ok: false, error: `NOT A TIME — ${iso}` };
  const next: Settings = { ...getSettings(), fableResetsAt: at === null ? null : new Date(at).toISOString() };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/**
 * Append weekly-pool readings, and ONLY those: `usage.pools.all` and/or `usage.pools.top`, each a
 * percentage read off claude.ai/usage, stamped `at` (now by default). The last 20 per pool are
 * kept. The anchor is not touched; it stays file-only.
 *
 * The same reasoning as `setUsagePlan`: a reading scales a bar on a meter. It grants no access,
 * allows no path and elevates nothing. A user-only channel, in neither AGENT_METHODS nor
 * REMOTE_METHODS, so no agent can tell the meter a pool is emptier than it is.
 */
export function addWeeklyReadings(
  readings: Partial<Record<PoolId, number | null>>,
  at: string = new Date().toISOString()
): { ok: boolean; error?: string; usage?: WeeklyUsageSettings } {
  const when = Date.parse(at);
  if (!Number.isFinite(when)) return { ok: false, error: `NOT A TIME — ${at}` };
  const current = getSettings();
  const pools = { ...current.usage.pools };
  let added = 0;
  for (const id of ['all', 'top'] as const) {
    const value = readings[id];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
      return { ok: false, error: `NOT A PERCENTAGE — ${String(value)} (0 to 100)` };
    }
    pools[id] = appendReading(pools[id], { at: new Date(when).toISOString(), percent: value });
    added++;
  }
  if (!added) return { ok: false, error: 'NO READING GIVEN' };
  const usage: WeeklyUsageSettings = { ...current.usage, pools };
  const result = writeSwitch({ ...current, usage });
  return result.ok ? { ok: true, usage } : result;
}

/**
 * Write the away-mode settings: the mode, the minutes and the model. ONLY those.
 *
 * The same reasoning as `setUsagePlan`: the in-app control picks between bounds that are fixed in
 * code (packages/shared/away.ts). It cannot widen them, allows no path and elevates nothing. The
 * one level that grants something, `work` (the away run may start sessions), is refused here and
 * can only be set by editing settings.json, so no write channel can hand an autonomous run more
 * authority. A user-only channel, not in AGENT_METHODS.
 */
export function setAwaySettings(patch: { mode?: unknown; afterMinutes?: unknown; model?: unknown }): { ok: boolean; error?: string } {
  const current = getSettings();
  const next: Settings = { ...current };
  if (patch.mode !== undefined) {
    if (!isAwayMode(patch.mode)) return { ok: false, error: `NOT AN AWAY MODE — ${String(patch.mode)}` };
    if (patch.mode === 'work') {
      return { ok: false, error: 'WORK MODE STARTS SESSIONS ON ITS OWN, SO IT IS SET ONLY IN settings.json ("awayMode": "work")' };
    }
    next.awayMode = patch.mode;
  }
  if (patch.afterMinutes !== undefined) next.awayAfterMinutes = clampAwayMinutes(patch.afterMinutes);
  if (patch.model !== undefined) {
    const model = String(patch.model).trim();
    if (!/^[a-z0-9][a-z0-9.\-[\]]{1,59}$/i.test(model)) return { ok: false, error: `NOT A MODEL NAME — ${model}` };
    next.awayModel = model;
  }
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/** The JARVIS face windows' global switch. User-only; see `avatarWindows`. */
export function setAvatarWindowsEnabled(on: boolean): { ok: boolean; error?: string } {
  const next: Settings = { ...getSettings(), avatarWindows: on === true };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/**
 * Remote on or off, and ONLY that (the port too, if given). The same reasoning as the others: the
 * server it starts binds 127.0.0.1, admits only paired devices, and can do only REMOTE_METHODS. A
 * user-only channel, in neither AGENT_METHODS nor REMOTE_METHODS, so nothing but William at the PC
 * can open the door. `remoteAllowedHosts` stays file-only.
 */
export function setRemoteSettings(patch: { enabled?: boolean; port?: number }): { ok: boolean; error?: string } {
  const next: Settings = { ...getSettings() };
  if (patch.enabled !== undefined) next.remoteEnabled = patch.enabled === true;
  if (patch.port !== undefined) {
    const port = Math.round(Number(patch.port));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return { ok: false, error: `NOT A USABLE PORT — ${String(patch.port)}` };
    next.remotePort = port;
  }
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/**
 * Manual control on or off, and ONLY that. The same reasoning as `setRemoteSettings`: a user-only
 * channel, in neither AGENT_METHODS nor REMOTE_METHODS, because this one opens a camera. The engine
 * paths and the camera list stay file-only.
 */
export function setGestureEnabled(on: boolean): { ok: boolean; error?: string } {
  const next: Settings = { ...getSettings(), gesture: { ...getSettings().gesture, enabled: on === true } };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/**
 * Voice on or off, and ONLY that. User-only like manual control, because it opens a microphone. The
 * engine paths, the port and the wake phrases stay file-only.
 */
export function setVoiceEnabled(on: boolean): { ok: boolean; error?: string } {
  const next: Settings = { ...getSettings(), voice: { ...getSettings().voice, enabled: on === true } };
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

/**
 * The link's three settings (docs/15-LINK.md), each checked: the role, the PC's address (tailnet
 * https or loopback, nothing else is kept), and the runner keepalive. User-only, as `remote` is.
 */
export function setLinkSettings(patch: { role?: unknown; primaryUrl?: unknown; wslRunner?: unknown }): { ok: boolean; error?: string } {
  const s = getSettings();
  const wanted = {
    role: patch.role !== undefined ? patch.role : s.link.role,
    primaryUrl: patch.primaryUrl !== undefined ? patch.primaryUrl : s.link.primaryUrl,
    wslRunner: patch.wslRunner !== undefined ? patch.wslRunner : s.link.wslRunner
  };
  const next = normaliseLinkSettings(wanted);
  if (typeof wanted.primaryUrl === 'string' && wanted.primaryUrl.trim() !== '' && next.primaryUrl === '') {
    return { ok: false, error: "NOT THE PC'S TAILNET ADDRESS — it looks like https://<pc>.<tailnet>.ts.net" };
  }
  if (wanted.role === 'satellite' && next.role !== 'satellite') {
    return { ok: false, error: "SET THE PC'S ADDRESS FIRST — a satellite needs somewhere to dial" };
  }
  return writeSwitch({ ...s, link: next });
}

/** One switch each for the JARVIS Voice blocks (docs/11). The rest of each block is file-only. */
function writeSwitch(next: Settings): { ok: boolean; error?: string } {
  try {
    mkdirSync(userDataDir(), { recursive: true });
    writeFileSync(settingsFile(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    cached = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `COULD NOT WRITE ${settingsFile()} — ${(err as Error).message}` };
  }
}

export function setHologramEnabled(on: boolean): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, hologram: { ...s.hologram, enabled: on === true } });
}

/**
 * The JARVIS Voice window's size, `{ w, h }` in DIPs (2026-09-27). One writer: main's `resize`
 * handler in services/hologram-window.ts, debounced 300 ms. A view preference; grants nothing.
 */
export function setHologramSize(size: HologramSize): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, hologram: { ...s.hologram, size: clampHologramSize(size) } });
}

export function setSpeechEnabled(on: boolean): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, speech: { ...s.speech, enabled: on === true } });
}

/** The DESK layout, remembered across starts (2026-09-27). Written only by `hologram:setDesk`. */
export function setHologramDesk(on: boolean): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, hologram: { ...s.hologram, desk: on === true } });
}

/**
 * Which display the Workbench fills (`hologram.workbench.display`, docs/14): 'window' or a monitor
 * number. Written only by `hologram:setWorkbench`. A view preference; grants nothing. The render
 * fraction beside it stays file-only.
 */
export function setHologramWorkbenchDisplay(display: 'window' | number): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, hologram: { ...s.hologram, workbench: { ...(s.hologram.workbench ?? {}), display } } });
}

/**
 * The Workbench's sound (`hologram.workbench.sound`: off, subtle or full; `.soundLevel`: 0 to 1;
 * docs/14). Written only by `hologram:setWorkbench`. A view preference; grants nothing. Either key
 * or both; the other, and `display` and `fraction` beside them, are left as they are. CHECKED here
 * too (`checkWorkbenchSound`): a word that is not one of the three or a level outside 0..1 is
 * refused in words and nothing is written. Never clamped, never guessed.
 */
export function setHologramWorkbenchSound(change: WorkbenchSoundChange): { ok: boolean; error?: string } {
  const checked = checkWorkbenchSound(change);
  if (!checked.ok) return { ok: false, error: checked.error };
  const s = getSettings();
  return writeSwitch({ ...s, hologram: { ...s.hologram, workbench: { ...(s.hologram.workbench ?? {}), ...checked.change } } });
}

/** Which Windows voice speaks (`speech.voice`). Written only by `speech:setVoice`, from the installed list. */
export function setSpeechVoice(voice: string): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, speech: { ...s.speech, voice } });
}

/** Which voice JARVIS speaks with: Windows' own, or a profile through the synthesis server. */
export function setSpeechBackend(backend: SpeechSettings['backend'], profile: string): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, speech: { ...s.speech, backend, profile } });
}

export function setDesktopEnabled(on: boolean): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, desktop: { ...s.desktop, enabled: on === true } });
}

/**
 * Gesture control of the desktop on or off, and ONLY that: `gesture.os.enabled` (docs/13 § Safety,
 * S5). The one writer besides a hand in the file. Reached only from services/gesture-os.ts
 * `setEnabled`, which only the user-only `gestureOs:setEnabled` and the tray call: in neither
 * AGENT_METHODS nor REMOTE_METHODS (test/gesture-os-contract.test.ts). It opens a camera and can
 * press the mouse, so it is nobody's to switch but William's. The stop key, the daemon's home and
 * everything else under `gesture.os`, `gesture.daemon` and `gesture.watch` stay file-only.
 */
export function setGestureOsEnabled(on: boolean): { ok: boolean; error?: string } {
  const s = getSettings();
  return writeSwitch({ ...s, gesture: { ...s.gesture, os: { ...(s.gesture.os ?? {}), enabled: on === true } } });
}

/**
 * The chrome's scale, and ONLY that (2026-09-27). The same reasoning as `setUsagePlan`: it sizes
 * the chrome, grants no access, allows no path and elevates nothing. A user-only channel
 * (`settings:setUiScale`), in neither AGENT_METHODS nor REMOTE_METHODS. Clamped to auto/1/2/3.
 */
export function setUiScale(raw: unknown): { ok: boolean; uiScale: UiScaleSetting; error?: string } {
  const uiScale = clampUiScale(raw);
  const result = writeSwitch({ ...getSettings(), uiScale });
  return result.ok ? { ok: true, uiScale } : { ok: false, uiScale: getSettings().uiScale, error: result.error ?? 'COULD NOT WRITE settings.json' };
}

/** Forget the cache so the next read picks up a hand-edited file. */
export function reloadSettings(): Settings {
  cached = null;
  return getSettings();
}

/**
 * Roots inside which activation needs no confirmation: the configured dev roots plus the user
 * profile, plus the repo itself so the board can always point at its own files.
 */
export function trustedRoots(): string[] {
  const settings = getSettings();
  return [
    ...settings.devRoots,
    app ? app.getPath('home') : homedir(),
    // The data home, so the board can always point at its own files. Outside the app that is the
    // working directory: see services/home.ts.
    homeRoot()
  ].map(normaliseRoot);
}

/** A root is a path: the one spelling `normalisePath` gives, so a root and a target compare equal. */
export const normaliseRoot = normalisePath;
