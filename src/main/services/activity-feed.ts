/**
 * The hologram's scene producer: what Claude is doing on this machine, as a picture.
 *
 * William, 2026-09-26: "every action Claude takes is aesthetically, visually represented in the
 * JARVIS Voice window … all files, folders and actions are assigned a permanent position on the
 * globe … when Claude accesses one, it is drawn into the centre from its pinned state, its
 * contents maximised, then minimised back when the next one comes."
 *
 * Source: EVERY Claude Code session on this machine, by tailing the transcripts Claude Code
 * itself writes under ~/.claude/projects/<slug>/<uuid>.jsonl (the same files services/usage.ts
 * reads for the meters). Only bytes appended after this feed started are read: history is never
 * replayed, so the globe shows now, not the archive.
 *
 * What it does with a file's CONTENTS: reads it, once, to draw it, and only when it lies under a
 * trusted root (devRoots, the user profile, the data home).
 *
 * WHAT IS SHOWN AT ALL (2026-11-30; services/path-admit.ts). Until then a path outside the trusted
 * roots still got its pin and its icon, and a word lifted from a shell command was a path like any
 * other: a review found a file under a private drive and a quoted `sed` expression holding an API
 * key on the globe. Now a path reaches the centre, the orbit and the map only when it is A PLACE:
 * under a trusted root, not a secret, and on the disk (or already on the map). A word of a command
 * that is not one is dropped where the command is read; anything else that is not one is dropped
 * here, counted, and never shown. Whose map and which agent is where still hear EVERY access: a
 * path that is never shown is still a sign of an agent at work.
 *
 * WHERE A PATH REALLY IS (the same day, after a second review). A place is judged by its REAL path
 * (services/path-admit.ts: a short name and a junction are followed), and that is what an access is
 * turned into before anyone is told of it (`placed`): one file is one place, at the centre, on the map
 * and where an orb sits. And A FILE'S TEXT IS READ ONLY FROM WHERE IT REALLY IS (`readPlace`, asked at
 * the moment of every read): the three tests this file made before a read were made on the path as it
 * was SPELLED, and a GitHub CLI `hosts.yml` spelled `github~1/hosts.yml` passed all three.
 *
 * NOT YET IS NOT NO. The disk is asked about a bounded number of paths a second, and each transcript
 * has its own share (`admitFrom`), so one that floods cannot spend what the others need. An access the
 * disk could not be asked about in its second is HELD (a small queue), asked again on the tick, and
 * shown then; what waits too long is let go and counted (`feedNotYetDropped`).
 * Nothing here writes anywhere but userData/globe-atlas.json (the pins).
 *
 * The rules that pick the centre are pure and tested: packages/shared/activity-events.ts.
 * The renderers are pure and tested: packages/shared/holo-content.ts.
 */
import { app } from 'electron';
import chokidar, { type FSWatcher } from 'chokidar';
import { closeSync, existsSync, openSync, readSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  emptySchedulerState,
  eventsFromMessage,
  schedulePriority,
  tickScheduler,
  type ActivityAccess,
  type SchedulerState,
  type TranscriptLine
} from '@shared/activity-events.js';
import { extensionOf, isSecretPath, kindOf, moonOf } from '@shared/globe-atlas.js';
import { folderFrom, paperFrom, terminalFrom, wireFrom } from '@shared/holo-content.js';
import { EMPTY_SCENE, accessPriority, type HoloContent, type HoloItem, type HoloScene } from '@shared/holo-scene.js';
import { filterAccesses, filterOrbit, filterScheduler, recentSessions, validSessionFilter, type SeenSession } from '@shared/holo-sessions.js';
import { normalisePath } from '@shared/usage.js';
import { flushAtlas, pinFor } from './globe-atlas-store.js';
import { admitFrom, admitPath, admitPending, drainAdmit, placePath, readPlace } from './path-admit.js';
import { trustedRoots } from './settings.js';
import { noteAgentTouches } from './workbench-agents.js';
import { noteAgentAccesses } from './workbench-sources.js';

type SceneListener = (scene: HoloScene) => void;

const TICK_MS = 250;
const ORBIT_CAP = 24;
const CONTENT_CAP_BYTES = 512 * 1024;
const PREVIOUS_TEXT_LRU = 32;
/** How long after an edit is announced before the file is read again for the "after" text. */
const AFTER_EDIT_MS = 1_500;
const FOLDER_TOP = 60;

const listeners = new Set<SceneListener>();
let current: HoloScene = EMPTY_SCENE;

let watcher: FSWatcher | null = null;
let tick: NodeJS.Timeout | null = null;
let afterEdit: NodeJS.Timeout | null = null;
let scheduler: SchedulerState = emptySchedulerState();
let focusedPath: string | null = null;
let focusSince = 0;

/** Bytes already consumed per transcript, and the partial trailing line. */
const offsets = new Map<string, number>();
const partial = new Map<string, string>();
let ready = false;

/** Most recent first. */
const recent = new Map<string, HoloItem>();
const iconCache = new Map<string, string | null>();
const previousText = new Map<string, string>();

export function onScene(cb: SceneListener): () => void {
  listeners.add(cb);
  cb(current);
  return () => { listeners.delete(cb); };
}

export function currentScene(): HoloScene {
  return current;
}

function emit(scene: HoloScene): void {
  current = scene;
  for (const cb of listeners) {
    try { cb(scene); } catch (err) { console.error('[activity] scene listener threw:', (err as Error).message); }
  }
}

/* ────────────────────────── icons ────────────────────────── */

async function iconFor(path: string, kind: HoloItem['kind']): Promise<string | undefined> {
  const key = kind === 'exe' || kind === 'folder' ? normalisePath(path) : `.${extensionOf(path)}`;
  if (iconCache.has(key)) return iconCache.get(key) ?? undefined;
  let url: string | null = null;
  try {
    if (existsSync(path)) {
      const image = await app.getFileIcon(path, { size: 'small' });
      if (!image.isEmpty()) url = image.toDataURL();
    }
  } catch { url = null; }
  iconCache.set(key, url);
  return url ?? undefined;
}

/* ────────────────────────── items and contents ────────────────────────── */

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function readText(path: string): string | null {
  try {
    const size = statSync(path).size;
    if (size > CONTENT_CAP_BYTES) {
      const fd = openSync(path, 'r');
      try {
        const buf = Buffer.alloc(CONTENT_CAP_BYTES);
        const n = readSync(fd, buf, 0, CONTENT_CAP_BYTES, 0);
        return buf.subarray(0, n).toString('utf8');
      } finally { closeSync(fd); }
    }
    return readFileSync(path, 'utf8');
  } catch { return null; }
}

function rememberText(path: string, text: string): void {
  previousText.delete(path);
  previousText.set(path, text);
  while (previousText.size > PREVIOUS_TEXT_LRU) {
    const oldest = previousText.keys().next().value;
    if (oldest === undefined) break;
    previousText.delete(oldest);
  }
}

async function itemFor(access: ActivityAccess): Promise<HoloItem | null> {
  const directory = access.directory || isDirectory(access.path);
  const kind = kindOf(access.path, { directory });
  // The map's own test, asked again here: a path it will not place is not shown at the centre either.
  const pin = pinFor(access.path, access.at);
  if (!pin) return null;
  const name = basename(access.path) || access.path;
  const item: HoloItem = {
    id: access.path,
    path: access.path,
    name,
    kind,
    lat: pin.lat,
    lon: pin.lon,
    priority: accessPriority(kind, access.action),
    lastSeen: access.at
  };
  // Media, the streaming rig, downloads and build output live on the moons (globe-atlas.ts).
  const moon = moonOf(access.path);
  if (moon) item.moon = moon;
  // [orbit layer, 2026-11-30] When the file itself was created, for the Workbench card's NEW: its
  // birth time on disk, or, for a write to a path that is not there yet, the time of the write.
  try { item.born = Math.round(statSync(access.path).birthtimeMs); } catch { if (access.action === 'write') item.born = access.at; }
  const icon = await iconFor(access.path, kind);
  if (icon) item.icon = icon;
  return item;
}

/** Models can be large; more than this is drawn as a pin and a name, never read into main. */
const MODEL_CAP_BYTES = 8 * 1024 * 1024;

function contentFor(item: HoloItem, access: ActivityAccess): HoloContent {
  const title = item.name;
  // WHERE IT REALLY IS, asked now, at the read: under a trusted root, and not a secret (the globe never draws a key or
  // an .env, and in stream mode it would be on camera: docs/07 § Secrets, § Streaming safety) nor anything in `.git`
  // or `node_modules`. A short name or a junction is followed first; nothing below reads by the path as it was spelled.
  const real = readPlace(item.path, { trustedRoots });
  if (!real) return { type: 'none', title };
  const ext = extensionOf(item.path);
  switch (item.kind) {
    case 'folder': {
      try {
        const entries = readdirSync(real, { withFileTypes: true }).slice(0, FOLDER_TOP * 2)
          .map((e) => ({ name: e.name, kind: kindOf(e.name, { directory: e.isDirectory() }) }));
        return folderFrom(entries, title);
      } catch { return { type: 'none', title }; }
    }
    case 'doc': {
      if (ext === 'pdf' || ext === 'docx' || ext === 'doc') {
        let size = 0;
        try { size = statSync(real).size; } catch { /* absent */ }
        return { type: 'paper', title, scrollFrom: 0, lines: [title, '', `[${ext.toUpperCase()}, ${Math.max(1, Math.round(size / 1024))} KB]`] };
      }
      const text = readText(real);
      if (text === null) return { type: 'none', title };
      rememberText(item.path, text);
      return paperFrom(text, title);
    }
    case 'code': {
      const text = readText(real);
      if (text === null) return { type: 'none', title };
      const before = access.action === 'edit' || access.action === 'write' ? (previousText.get(item.path) ?? text) : text;
      rememberText(item.path, text);
      return terminalFrom(before, text, title, ext);
    }
    case 'model': {
      try {
        if (statSync(real).size > MODEL_CAP_BYTES) return { type: 'none', title };
        const bytes = new Uint8Array(readFileSync(real));
        return wireFrom(bytes, ext, title);
      } catch { return { type: 'none', title }; }
    }
    default:
      return { type: 'none', title };
  }
}

function sessionCaption(access: ActivityAccess, cwd: string | undefined): string | undefined {
  const dir = cwd ? basename(cwd.replace(/[\\/]+$/, '')) : '';
  const id = access.session ? access.session.slice(0, 8) : '';
  return [dir, id].filter(Boolean).join(' · ') || undefined;
}

/* ────────────────────────── the scene ────────────────────────── */

const cwdBySession = new Map<string, string>();

/*
 * The session picker (2026-09-27, packages/shared/holo-sessions.ts). Every session that writes an
 * assistant line is remembered with its cwd and when; every item that reaches the centre remembers
 * which sessions put it there. A filter narrows what the scheduler is offered and what the orbit
 * keeps; it never changes what is tailed.
 */
const seenSessions = new Map<string, SeenSession>();
const touchedBy = new Map<string, Set<string>>();
let sessionFilter: string | null = null;
let sessionsKey = '';

function sessionsNow(): HoloScene['sessions'] {
  const list = recentSessions(seenSessions, Date.now(), sessionFilter);
  sessionsKey = list.map((x) => x.id).join('|');
  return list;
}

function orbitOf(items: HoloItem[]): HoloItem[] {
  return filterOrbit(items, touchedBy, sessionFilter).slice(0, ORBIT_CAP);
}

/**
 * Rebuilds overlap: the icon lookup awaits, and a tick or a new access can start another rebuild
 * before the first has emitted. Only the newest may emit, or an older focus lands on screen after
 * the newer one and the globe shows the wrong file until the next change.
 */
let rebuildGeneration = 0;

async function rebuildScene(): Promise<void> {
  const generation = ++rebuildGeneration;
  const focus = scheduler.focus;
  if (!focus) {
    emit({ orbit: orbitOf([...recent.values()].reverse()), focus: null, queue: scheduler.queue.length, sessions: sessionsNow(), filter: sessionFilter });
    return;
  }
  const item = await itemFor(focus.access);
  if (generation !== rebuildGeneration) return;
  if (!item) {
    // Not a place (it went between being read and being shown, or nothing guards the map): the centre stays empty.
    emit({ orbit: orbitOf([...recent.values()].reverse()), focus: null, queue: scheduler.queue.length, sessions: sessionsNow(), filter: sessionFilter });
    return;
  }
  recent.delete(item.id);
  recent.set(item.id, item);
  const by = touchedBy.get(item.id) ?? new Set<string>();
  if (focus.access.session) by.add(focus.access.session);
  touchedBy.set(item.id, by);
  const orbitNow = orbitOf([...recent.values()].reverse());
  while (recent.size > ORBIT_CAP * 2) {
    const oldest = recent.keys().next().value;
    if (oldest === undefined) break;
    recent.delete(oldest);
    touchedBy.delete(oldest);
  }
  const content = contentFor(item, focus.access);
  const scene: HoloScene = {
    orbit: orbitNow,
    focus: { item, content, since: focusSince, action: focus.access.action },
    queue: scheduler.queue.length,
    session: sessionCaption(focus.access, cwdBySession.get(focus.access.session)),
    sessions: sessionsNow(),
    filter: sessionFilter
  };
  emit(scene);

  // An edit is announced before it lands: read the file again shortly after, and if it changed,
  // show the typing from what it was to what it is.
  // A secret is a secret here too: `contentFor` refuses a key or an .env, and so must this re-read,
  // or an edited secrets file would have its text typed out on the globe (found 2026-11-30). And it is asked
  // AGAIN at the read, by where the path really is THEN: what a path leads to can change in a second and a half.
  if ((focus.access.action === 'edit' || focus.access.action === 'write') && item.kind === 'code' && !isSecretPath(item.path)) {
    if (afterEdit) clearTimeout(afterEdit);
    const before = previousText.get(item.path) ?? '';
    const path = item.path;
    afterEdit = setTimeout(() => {
      afterEdit = null;
      if (focusedPath !== path) return;
      const real = readPlace(path, { trustedRoots });
      const after = real ? readText(real) : null;
      if (after === null || after === before) return;
      rememberText(path, after);
      emit({ ...current, focus: current.focus ? { ...current.focus, content: terminalFrom(before, after, item.name, extensionOf(path)) } : null });
    }, AFTER_EDIT_MS);
  }
}

function applyFocus(now: number): void {
  const path = scheduler.focus?.access.path ?? null;
  if (path !== focusedPath) {
    focusedPath = path;
    focusSince = now;
  }
  void rebuildScene();
}

function onTick(): void {
  const now = Date.now();
  // What the disk could not be asked about in its second is asked now, and what has an answer is shown.
  retryHeld(now);
  const { state, changed } = tickScheduler(scheduler, now);
  scheduler = state;
  if (changed) { applyFocus(now); return; }
  // A session went quiet past the window, or a new one spoke: the picker's list changed.
  const key = recentSessions(seenSessions, now, sessionFilter).map((x) => x.id).join('|');
  if (key !== sessionsKey) void rebuildScene();
}

function offer(accesses: ActivityAccess[]): void {
  const shown = filterAccesses(accesses, sessionFilter);
  if (!shown.length) return;
  const now = Date.now();
  const result = schedulePriority(scheduler, shown, now);
  scheduler = result.state;
  if (result.changed) applyFocus(now);
}

/**
 * The session picker's choice (`hologram:setSessionFilter`, user-only): one session's accesses
 * alone, or all of them (null). The focus and queue from other sessions go at once, the orbit keeps
 * only what that session touched, and the scene is pushed again.
 */
export function setSessionFilter(id: unknown): { ok: boolean; filter: string | null; error?: string } {
  const next = validSessionFilter(id, seenSessions);
  if (next === undefined) return { ok: false, filter: sessionFilter, error: 'NO SUCH SESSION ON THIS MACHINE' };
  sessionFilter = next;
  const narrowed = filterScheduler(scheduler, sessionFilter);
  scheduler = narrowed.state;
  if (narrowed.changed) applyFocus(Date.now());
  else void rebuildScene();
  return { ok: true, filter: sessionFilter };
}

/* ────────────────────────── tailing the transcripts ────────────────────────── */

function projectsDir(): string {
  return join(homedir(), '.claude', 'projects');
}

/**
 * ONE FILE IS ONE PLACE. An access as it was read off a transcript, turned into the place its path
 * really is (services/path-admit.ts `placePath`: a short name, a `.` segment and a junction are
 * followed). One that is not a place, or not yet, is left as it was spelled: it is still a sign of an
 * agent at work for whoever counts those, and each consumer refuses it for itself.
 */
function placed(access: ActivityAccess): ActivityAccess {
  const place = placePath(access.path);
  return place && place !== access.path ? { ...access, path: place } : access;
}

/*
 * NOT YET IS NOT NO (2026-11-30, after a review: two hundred junk paths in one forged transcript line spent the
 * second's whole budget, and a real agent's real touch in the same second was refused and FORGOTTEN). An access
 * whose path the disk could not be asked about in its second waits here, by the transcript it came from, and is
 * handed on when the answer is in. Bounded: so many in all, each for so long; what is let go is counted.
 */
const HELD_CAP = 256;
/** And from any one transcript: as many as the gate itself keeps waiting for one source, so a flood holds its own, not everyone's. */
const HELD_PER_FILE = 16;
const HELD_MS = 15_000;
const waiting: { file: string; access: ActivityAccess; since: number }[] = [];
/** Accesses that waited for the disk and were let go without an answer. A number: what they named is kept nowhere. */
let notYetDropped = 0;

export function feedNotYetDropped(): number {
  return notYetDropped;
}

function holdForLater(file: string, held: readonly ActivityAccess[], now: number): void {
  if (!held.length) return;
  for (const access of held) waiting.push({ file, access, since: now });
  // Its own oldest go first; then, with the whole list full, the oldest of all.
  let mine = 0;
  for (const w of waiting) if (w.file === file) mine++;
  for (let i = 0; mine > HELD_PER_FILE && i < waiting.length;) {
    if (waiting[i]!.file === file) { waiting.splice(i, 1); mine--; notYetDropped++; } else i++;
  }
  while (waiting.length > HELD_CAP) { waiting.shift(); notYetDropped++; }
}

function retryHeld(now: number): void {
  // Ask what is waiting, as far as this second's budget goes: a round at a time, one path from each transcript.
  drainAdmit();
  if (!waiting.length) return;
  const still: typeof waiting = [];
  const ready: ActivityAccess[] = [];
  for (const w of waiting) {
    // Asked again, against its own transcript's share of the second. A yes is a touch, and may be shown.
    const access = admitFrom(w.file, () => placed(w.access));
    if (admitFrom(w.file, () => admitPath(access.path))) { ready.push(access); continue; }
    // The disk has said no: it was only ever junk. Otherwise it is NOT YET once more, and it waits, but not for ever.
    if (!admitPending(w.access.path)) continue;
    if (now - w.since > HELD_MS || now < w.since) notYetDropped++; else still.push(w);
  }
  waiting.length = 0;
  waiting.push(...still);
  if (!ready.length) return;
  // Late, and in the order they were read. Whose map heard each the first time, as a sign of work, under the path as it
  // was spelled; an agent's WRITE is told to it again now that the place is known, so its stamp lands on the right slot.
  // Which agent is where, and the centre, hear them now.
  const writes = ready.filter((a) => a.action === 'edit' || a.action === 'write');
  if (writes.length) noteAgentAccesses(writes);
  noteAgentTouches(ready);
  offer(ready);
}

function consume(file: string): void {
  let size: number;
  try { size = statSync(file).size; } catch { return; }
  const from = offsets.get(file) ?? 0;
  if (size < from) { offsets.set(file, 0); partial.set(file, ''); return; }
  if (size === from) return;
  let chunk: string;
  try {
    const fd = openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - from);
      const n = readSync(fd, buf, 0, buf.length, from);
      chunk = buf.subarray(0, n).toString('utf8');
    } finally { closeSync(fd); }
  } catch { return; }
  offsets.set(file, size);
  const text = (partial.get(file) ?? '') + chunk;
  const lines = text.split('\n');
  partial.set(file, lines.pop() ?? '');
  // EVERY PATH ASKED ABOUT IN HERE IS THIS TRANSCRIPT'S (services/path-admit.ts `within`): by this file's own reading
  // and by whoever it hands the accesses to. So one transcript spends its own share of a second's stats, not everyone's.
  admitFrom(file, () => {
    const read: ActivityAccess[] = [];
    for (const raw of lines) {
      if (!raw.trim()) continue;
      let line: TranscriptLine;
      try { line = JSON.parse(raw) as TranscriptLine; } catch { continue; }
      if (line.type !== 'assistant') continue;
      if (typeof line.sessionId === 'string' && typeof line.cwd === 'string') cwdBySession.set(line.sessionId, line.cwd);
      if (typeof line.sessionId === 'string' && line.sessionId) {
        seenSessions.set(line.sessionId, { cwd: typeof line.cwd === 'string' ? line.cwd : seenSessions.get(line.sessionId)?.cwd, lastSeen: Date.now() });
      }
      // A word of a shell command is a path only if the disk says so (packages/shared/activity-events.ts `bashAccess`).
      read.push(...eventsFromMessage(line, undefined, undefined, undefined, { admit: admitPath }));
    }
    // ONE FILE IS ONE PLACE: each access is the place its path really is, before anyone is told of it.
    const accesses = read.map(placed);
    /*
     * The Workbench hears EVERY access, before the scheduler picks which one reaches the centre (it
     * drops most of a burst, and a write it dropped is still an agent's write): whose map
     * (services/workbench-sources.ts: a write is stamped as an agent's, a command remembered, so a change
     * they explain is never called his) and which agent is where (services/workbench-agents.ts).
     */
    if (accesses.length) {
      noteAgentAccesses(accesses);
      noteAgentTouches(accesses);
    }
    // What may be SHOWN: a place, and nothing else. Each consumer asks again (the map in `pinFor`, the agents' report in `touched`).
    offer(accesses.filter((a) => admitPath(a.path)));
    // NOT YET is not no: what the disk could not be asked about this second waits, and is handed on when it has answered.
    const held: ActivityAccess[] = [];
    for (const a of accesses) if (admitPending(a.path)) held.push(a);
    holdForLater(file, held, Date.now());
  });
}

/**
 * The sessions the picker offers (a transcript line within ten minutes), each with its folder as its
 * own transcript gave it: what the Workbench's agents report reads (services/workbench-agents.ts).
 * A session started outside SkynetOS is known this way alone.
 */
export function feedSessions(now: number = Date.now()): { id: string; lastSeen: number; cwd?: string }[] {
  return recentSessions(seenSessions, now, sessionFilter).map((s) => {
    const cwd = seenSessions.get(s.id)?.cwd;
    return cwd ? { id: s.id, lastSeen: s.lastSeen, cwd } : { id: s.id, lastSeen: s.lastSeen };
  });
}

export function startActivityFeed(): void {
  if (watcher) return;
  const dir = projectsDir();
  if (!existsSync(dir)) {
    console.log(`[activity] no transcripts at ${dir}; the globe stays idle`);
    return;
  }
  ready = false;
  watcher = chokidar.watch(dir, {
    depth: 2,
    ignoreInitial: false,
    ignored: (path: string, stats?: { isFile(): boolean }) => Boolean(stats?.isFile() && !path.endsWith('.jsonl')),
    awaitWriteFinish: false,
    usePolling: false
  });
  watcher.on('add', (file: string) => {
    if (!file.endsWith('.jsonl')) return;
    if (!ready) {
      // Present at start: remember where it ends and read only what comes after.
      try { offsets.set(file, statSync(file).size); } catch { offsets.set(file, 0); }
      partial.set(file, '');
      return;
    }
    offsets.set(file, 0);
    partial.set(file, '');
    consume(file);
  });
  watcher.on('change', (file: string) => { if (file.endsWith('.jsonl')) consume(file); });
  watcher.on('unlink', (file: string) => { offsets.delete(file); partial.delete(file); });
  watcher.on('ready', () => { ready = true; });
  watcher.on('error', (err: unknown) => console.error('[activity] watcher error:', (err as Error).message));
  tick = setInterval(onTick, TICK_MS);
}

export function stopActivityFeed(): void {
  if (tick) { clearInterval(tick); tick = null; }
  if (afterEdit) { clearTimeout(afterEdit); afterEdit = null; }
  const w = watcher;
  watcher = null;
  if (w) void w.close().catch(() => undefined);
  offsets.clear();
  partial.clear();
  flushAtlas();
}
