import { promises as fsp } from 'node:fs';
import { join } from 'node:path';
import { eventsFromMessage, isShellTool } from '@shared/activity-events.js';
import { normalisePath } from '@shared/usage.js';
import { SINCE_QUIET_AFTER_MS, SINCE_QUIET_BEFORE_MS, type TranscriptFacts, type TranscriptSpan, type TranscriptTail } from '@shared/workbench-since-build.js';
import { claudeProjectsDir } from './conversations.js';

/**
 * A reader of PAST Claude Code transcripts: what a session did, between two times.
 *
 * The activity feed (activity-feed.ts) reads only bytes appended after it started; usage.ts reads
 * every file whole for the meters. Neither can say what happened while William was away. This can,
 * and it is written to be used again (a session's replay will want the same facts).
 *
 * WHERE. The same files the others read, found by the same rule (`claudeProjectsDir()`, one folder a
 * working directory, `<session>.jsonl` in it), and one more place they do not look: a session's
 * subagents write their own files, `<session>/subagents/<agent>.jsonl`. On this machine that is most
 * of the bytes, and most of the writes: an agent that hands the editing to a subagent has an almost
 * empty transcript of its own. A subagent's work is counted as its parent session's.
 *
 * WHAT IS TAKEN, and nothing else: the session's id (the file's own name: the id `claude --resume`
 * takes), its working folder, the times of its lines, where its turns ended, the spans its shell
 * commands ran for, and for the file tools the PATH and the time. Which calls are file tools, how a
 * relative path is resolved and how a path is spelled are not decided here: each tool call is handed
 * to `eventsFromMessage` (packages/shared/activity-events.ts), the globe's own reader, and what it
 * calls an edit or a write is one (a file-writing tool of an outside server too, where its name and
 * its input make the path plain). NO WORD OF A SHELL COMMAND IS READ AS A PATH HERE: `eventsFromMessage`
 * is given nothing to admit one with. Never the text of a write, a prompt, or a tool's output. Three
 * things are read from a tool's ANSWER, all flags: whether it was an error (an edit that was refused
 * or failed changed nothing, and is not counted), whether Claude Code said the write created the
 * file, and whether a shell command was sent to the BACKGROUND.
 *
 * WHEN IT WAS AT WORK (2026-11-30, for "changed on disk, no agent active"): the time of EVERY line of
 * the conversation that is read (`active`), a sidechain's too, joined where they are no more than
 * eleven minutes apart. And where the file cannot say (`maybe`): a command sent to the background
 * runs on after its tool has answered. Its end is on record only when Claude Code's own notice of it
 * names the call (`<tool-use-id>`, the one thing read from that notice) or the session stopped it by
 * its id; otherwise it may have run to the end of the window, and that is what is said.
 *
 * AND WHERE THE FILE ITSELF COULD NOT BE READ (2026-11-30, after a second review): a shell call that
 * fell out of the table of calls being waited for (its answer is then never decoded, so whether it went
 * to the background is not known), and a line of the conversation that would not parse, was too long to
 * hold, or carried no time, may each hide a command sent to the background. Each is a `maybe` from the
 * last time the file gave before it. A half-written LAST line is the line being written, not damage.
 *
 * OLDER TRANSCRIPTS (the same review). `readTranscripts` used to read only what was written in the
 * window. A command sent to the background BEFORE the window, by a session that has said nothing since,
 * is in a transcript last written before it, and may be running still. So with `olderFrom` the sweep
 * also reads what was last written from then up to the window (the caller says how far back: to the
 * machine's last start when it knows that, else everything), after the window's own, through the same
 * deadline and the same cache; what of those was not read to its end is counted apart (`olderUnread`).
 *
 * HOW. Files run to tens of megabytes here and can be far larger, so none is ever read whole: a
 * megabyte at a time, lines cut on the bytes. Most of a transcript is tool output, which is never
 * decoded: a line is turned into text and parsed only when its bytes say it is a line of the
 * conversation, and a tool's answer only when it answers a call being waited for. It stops at the
 * end of the window (`to`), and at a deadline when it is given one. A half-written last line is
 * counted and left; a line that will not parse is counted and skipped; so is one too long to hold.
 *
 * No Electron import, and the disk is a dependency: the tests run it on files they write themselves.
 */

/* ────────────────────────── the disk it needs ────────────────────────── */

export interface TranscriptHandle {
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

export interface TranscriptDirent { name: string; isFile(): boolean; isDirectory(): boolean }

export interface TranscriptFs {
  readdir(dir: string): Promise<TranscriptDirent[]>;
  stat(path: string): Promise<{ size: number; mtimeMs: number }>;
  open(path: string): Promise<TranscriptHandle>;
}

export const nodeTranscriptFs: TranscriptFs = {
  readdir: (dir) => fsp.readdir(dir, { withFileTypes: true }),
  stat: (path) => fsp.stat(path),
  open: (path) => fsp.open(path, 'r')
};

/* ────────────────────────── finding them ────────────────────────── */

export interface TranscriptRef {
  file: string;
  /** The session the file belongs to: its own name, or for a subagent the folder it is under. */
  session: string;
  subagent: boolean;
  size: number;
  /** ms since epoch. */
  mtime: number;
}

export interface TranscriptListing {
  /** Newest first. Only those written at or after `since`. */
  files: TranscriptRef[];
  /** Every transcript found, before the cut by `since`. */
  found: number;
  /** Folders that could not be listed. */
  unreadable: number;
  /** The projects folder itself: there, not there (no Claude Code has run here), or not listable. */
  root: 'ok' | 'absent' | 'unreadable';
}

/** A session id as a file name gives it: what `conversationFile` accepts, a little wider. Nothing else is a transcript. */
const SESSION_ID = /^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$/;
const EXT = '.jsonl';

const codeOf = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? '');
const notThere = (err: unknown): boolean => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';

/** Run `task` over `items`, at most `width` at a time. */
async function pooled<T>(items: readonly T[], width: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await task(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
}

/**
 * Every transcript under the projects folder that was written at or after `since`: each session's own
 * file and its subagents'. One readdir a folder and one stat a file; nothing is opened.
 */
export async function listTranscripts(root: string = claudeProjectsDir(), opts: { since?: number; fs?: TranscriptFs } = {}): Promise<TranscriptListing> {
  const fs = opts.fs ?? nodeTranscriptFs;
  const since = opts.since ?? 0;
  const out: TranscriptListing = { files: [], found: 0, unreadable: 0, root: 'ok' };
  let projects: TranscriptDirent[];
  try { projects = await fs.readdir(root); } catch (err) {
    out.root = notThere(err) ? 'absent' : 'unreadable';
    return out;
  }
  const candidates: { file: string; session: string; subagent: boolean }[] = [];
  await pooled(projects.filter((p) => p.isDirectory()), 8, async (project) => {
    const dir = join(root, project.name);
    let entries: TranscriptDirent[];
    try { entries = await fs.readdir(dir); } catch { out.unreadable++; return; }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(EXT)) {
        const session = entry.name.slice(0, -EXT.length);
        if (SESSION_ID.test(session)) candidates.push({ file: join(dir, entry.name), session, subagent: false });
      } else if (entry.isDirectory() && SESSION_ID.test(entry.name)) {
        const sub = join(dir, entry.name, 'subagents');
        let agents: TranscriptDirent[];
        try { agents = await fs.readdir(sub); } catch (err) { if (!notThere(err)) out.unreadable++; continue; }
        for (const agent of agents) if (agent.isFile() && agent.name.endsWith(EXT)) candidates.push({ file: join(sub, agent.name), session: entry.name, subagent: true });
      }
    }
  });
  out.found = candidates.length;
  await pooled(candidates, 16, async (c) => {
    try {
      const st = await fs.stat(c.file);
      // A second of slack: a file's time and a line's time are two clocks.
      if (st.mtimeMs >= since - 1000) out.files.push({ ...c, size: st.size, mtime: st.mtimeMs });
    } catch { /* gone between the listing and the stat: not a transcript any more */ }
  });
  out.files.sort((a, b) => b.mtime - a.mtime || (a.file < b.file ? -1 : 1));
  return out;
}

/* ────────────────────────── reading one ────────────────────────── */

export interface TranscriptReadOptions {
  /** The window, ms since epoch. Nothing older than `from` is kept; no line after `to` is taken. */
  from: number;
  to: number;
  /** Stop when `clock()` passes this, and say so (`cut`). */
  deadline?: number;
  clock?: () => number;
  fs?: TranscriptFs;
  /** How much is read at a time. A megabyte. */
  chunkBytes?: number;
  /** A line longer than this is skipped and counted, never held. 64 MB. */
  maxLineBytes?: number;
}

export interface TranscriptStats {
  /** Bytes read off the disk. */
  bytes: number;
  lines: number;
  /** Lines that were turned into text and parsed: the rest were never decoded. */
  parsed: number;
  /** Lines that had to be parsed and would not. Counted, skipped. */
  malformed: number;
  /** 1 when the file ended in a line with no end that would not parse: being written as it was read. */
  partial: number;
  /** Lines longer than `maxLineBytes`. */
  oversized: number;
  /** Lines of the conversation with no time: they cannot be placed, so they are left out. */
  untimed: number;
  /** Writes whose tool answered with an error: refused, or failed. They changed nothing. */
  refused: number;
  /** The longest this held the thread between two awaits, ms. */
  heldMs: number;
}

export interface TranscriptRead {
  facts: TranscriptFacts;
  stats: TranscriptStats;
  /** The deadline came first: `facts` is what had been read, and is marked `partial`. */
  cut: boolean;
  /** A line dated after `to` was left out: the same file read with a later `to` would say more. */
  later: boolean;
}

/** Lines are not written in perfect order of time (a minute back is common): only this far past `to` is the end. */
const STOP_MARGIN_MS = 10 * 60_000;
const PENDING_CAP = 512;
const PATH_MAX = 32_767;

// The bytes that say what a line is, as Claude Code writes it (one compact JSON object a line). They
// are a reason to parse, never the answer: what a line is, is what its parsed `type` says.
const N_ASSISTANT = Buffer.from('"type":"assistant"');
const N_USER = Buffer.from('"type":"user"');
const N_SYSTEM = Buffer.from('"type":"system"');
const N_ANSWER = Buffer.from('"tool_use_id":"');

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Is this tool a shell? Asked of the globe's own reader (`isShellTool`): there is no second list of names here. */
const isShell = (name: string): boolean => isShellTool(name);

/**
 * The paths a tool call writes or edits, by the globe's own rules; none when it is not a file tool.
 * One for a file tool; a move by an outside server's tool names two.
 */
function writePaths(block: Json, cwd: string | undefined): string[] {
  const out: string[] = [];
  for (const hit of eventsFromMessage({ type: 'assistant', cwd, message: { content: [block] } }, undefined, '', 0)) {
    if ((hit.action === 'edit' || hit.action === 'write') && hit.path && hit.path.length <= PATH_MAX && !out.includes(hit.path)) out.push(hit.path);
  }
  return out;
}

interface PendingWrite { paths: string[]; at: number; needle: Buffer }
interface PendingCommand { at: number; needle: Buffer; background: boolean }

/** Stretches of activity no more than this apart are kept as one: nothing asked of them can tell the difference. */
const JOIN_MS = SINCE_QUIET_BEFORE_MS + SINCE_QUIET_AFTER_MS;
/** Background commands whose end is being looked for, at most. */
const BACKGROUND_CAP = 256;
/** The id of the tool call a task notice is about: the one thing read from that notice. */
const NOTICE_TOOL = /<tool-use-id>([A-Za-z0-9_-]{1,256})<\/tool-use-id>/g;

function trim<K, V>(map: Map<K, V>): void {
  while (map.size > PENDING_CAP) {
    const oldest = map.keys().next();
    if (oldest.done) return;
    map.delete(oldest.value);
  }
}

/**
 * One transcript, between `from` and `to`. Rejects only when the file cannot be opened or read; a
 * line it cannot make sense of is counted in `stats` and never stops it.
 */
export async function readTranscript(ref: TranscriptRef, opts: TranscriptReadOptions): Promise<TranscriptRead> {
  const fs = opts.fs ?? nodeTranscriptFs;
  const clock = opts.clock ?? Date.now;
  const chunkBytes = Math.max(1024, opts.chunkBytes ?? 1 << 20);
  const maxLine = Math.max(chunkBytes, opts.maxLineBytes ?? 64 << 20);
  const { from, to } = opts;

  const facts: TranscriptFacts = { session: ref.session, subagent: ref.subagent, writes: [], commands: [], turnEnds: [], lastAt: 0, tail: 'none', tailAt: 0 };
  const stats: TranscriptStats = { bytes: 0, lines: 0, parsed: 0, malformed: 0, partial: 0, oversized: 0, untimed: 0, refused: 0, heldMs: 0 };
  const writes = new Map<string, PendingWrite>();
  const commands = new Map<string, PendingCommand>();
  let cwd: string | undefined;
  let sawOrigin = false;
  let lastEnd = '';
  let later = false;
  let stop = false;
  /** The newest answer that was not parsed (it answered no call being waited for): where it is in the file. */
  let skipped: { offset: number; length: number } | null = null;

  /** When the turn the conversation is in began: a call made before it and never answered belongs to a turn that was cut short. */
  let turnAt = 0;

  /** The newest time any line gave so far: where something that could NOT be read is placed. */
  let newest = 0;
  /** From when this file may hide a command sent to the background (a line that could not be read). Null: it hides nothing. */
  let holeAt: number | null = null;
  const hole = (): void => { if (holeAt === null) holeAt = newest > 0 ? newest : 1; };
  /** The table of shell calls being waited for is full: the oldest is let go, and what its answer would have said is not known. */
  const forget = (): void => {
    while (commands.size > PENDING_CAP) {
      const oldest = commands.entries().next();
      if (oldest.done) return;
      commands.delete(oldest.value[0]);
      (facts.maybe ??= []).push({ from: oldest.value[1].at });
    }
  };

  /** When it was at work: every line's time and every answered command's span, joined as they come. */
  const stretches: [number, number][] = [];
  const seen = (from: number, end: number = from): void => {
    const last = stretches[stretches.length - 1];
    if (last && from <= last[1] + JOIN_MS && end >= last[0] - JOIN_MS) { if (from < last[0]) last[0] = from; if (end > last[1]) last[1] = end; }
    else stretches.push([from, end]);
  };
  /** Commands sent to the background and not seen to end: by the id of the call, and that id by the task's own. */
  const background = new Map<string, number>();
  const taskOf = new Map<string, string>();
  const ended = (id: string, at: number): void => {
    const from = background.get(id);
    if (from === undefined) return;
    background.delete(id);
    if (at >= from) seen(from, at);
  };

  const setTail = (tail: TranscriptTail, at: number): void => { facts.tail = tail; facts.tailAt = at; skipped = null; };
  const did = (at: number): void => { if (at > facts.lastAt) facts.lastAt = at; };

  const waitedFor = (line: Buffer): boolean => {
    for (const w of writes.values()) if (line.indexOf(w.needle) >= 0) return true;
    for (const c of commands.values()) if (line.indexOf(c.needle) >= 0) return true;
    return false;
  };

  /** One line of the conversation, parsed. */
  const take = (o: Json): void => {
    const type = o['type'];
    if (type !== 'assistant' && type !== 'user' && type !== 'system') return;
    const at = typeof o['timestamp'] === 'string' ? Date.parse(o['timestamp']) : NaN;
    // It cannot be placed, so nothing in it is taken: and what it held (a call sent to the background?) is not known.
    if (!Number.isFinite(at)) { stats.untimed++; hole(); return; }
    if (at > to) { later = true; if (at > to + STOP_MARGIN_MS) stop = true; return; }
    if (at > newest) newest = at;
    // In a session's own file a sidechain line is a subagent's, written inline (older Claude Code):
    // its writes are the session's, but it is not where the session's own conversation stands.
    const own = ref.subagent || o['isSidechain'] !== true;
    const lineCwd = typeof o['cwd'] === 'string' && o['cwd'] ? o['cwd'] : undefined;
    if (lineCwd && own) cwd = lineCwd;
    const message = isRecord(o['message']) ? o['message'] : null;
    const content = message && Array.isArray(message['content']) ? (message['content'] as unknown[]) : [];
    // A line is a sign of work, whoever's it is (a subagent written inline is at work too).
    seen(at);

    if (type === 'assistant') {
      let called = false;
      for (const block of content) {
        if (!isRecord(block) || block['type'] !== 'tool_use' || typeof block['name'] !== 'string') continue;
        called = true;
        const id = typeof block['id'] === 'string' ? block['id'] : '';
        if (!id || id.length > 256) continue;
        const input = isRecord(block['input']) ? block['input'] : {};
        // The session stopping a background command by its id: that is its end.
        if (background.size && /kill|stop/i.test(block['name'])) {
          for (const value of Object.values(input)) { const call = typeof value === 'string' ? taskOf.get(value) : undefined; if (call) ended(call, at); }
        }
        const paths = writePaths(block, lineCwd ?? cwd);
        if (paths.length) { writes.set(id, { paths, at, needle: Buffer.from(id) }); trim(writes); }
        else if (isShell(block['name'])) { commands.set(id, { at, needle: Buffer.from(id), background: input['run_in_background'] === true }); forget(); }
      }
      if (!own) return;
      did(at);
      const reason = message?.['stop_reason'];
      if (o['isApiErrorMessage'] === true) setTail('failed', at);
      else if (called || reason === 'tool_use') setTail('tool', at);
      else if (reason === 'end_turn') {
        // Every block of one message is a line of its own and each carries the reason: one turn, once.
        const id = typeof message?.['id'] === 'string' ? message['id'] : '';
        if (id ? id !== lastEnd : facts.tail !== 'closed') { if (at >= from) facts.turnEnds.push(at); }
        lastEnd = id;
        setTail('closed', at);
      } else setTail('model', at);
      return;
    }

    if (type === 'user') {
      const answers = content.filter((b): b is Json => isRecord(b) && b['type'] === 'tool_result');
      if (answers.length) {
        for (const answer of answers) {
          const id = typeof answer['tool_use_id'] === 'string' ? answer['tool_use_id'] : '';
          const w = writes.get(id);
          if (w) {
            writes.delete(id);
            if (answer['is_error'] === true) stats.refused++;
            else if (at >= from) {
              const result = o['toolUseResult'];
              const created = answers.length === 1 && w.paths.length === 1 && isRecord(result) && result['type'] === 'create';
              for (const path of w.paths) facts.writes.push(created ? { path, at: w.at, doneAt: at, created: true } : { path, at: w.at, doneAt: at });
            }
          }
          const c = commands.get(id);
          if (c) {
            commands.delete(id);
            // It ran from its call to its answer: at work for all of that, however long it was.
            if (at >= c.at) seen(c.at, at);
            if (at >= from) facts.commands.push({ from: c.at, to: at });
            // Sent to the background (asked for, or Claude Code's own answer says it has a task of its own):
            // it runs on from here, and only a notice of its end, or a stop, says for how long.
            const result = o['toolUseResult'];
            const task = answers.length === 1 && isRecord(result) && typeof result['backgroundTaskId'] === 'string' ? result['backgroundTaskId'] : '';
            if ((c.background || task) && answer['is_error'] !== true) {
              background.set(id, c.at);
              if (task && task.length <= 256) taskOf.set(task, id);
              if (background.size > BACKGROUND_CAP) { const oldest = background.keys().next(); if (!oldest.done) { facts.maybe ??= []; facts.maybe.push({ from: background.get(oldest.value)! }); background.delete(oldest.value); } }
              if (taskOf.size > BACKGROUND_CAP * 2) { const oldest = taskOf.keys().next(); if (!oldest.done) taskOf.delete(oldest.value); }
            }
          }
        }
        if (own) { did(at); setTail('model', at); }
        return;
      }
      // Claude Code's own notice that a background task ended names the call that started it. Only that id is read.
      if (background.size) {
        const texts = typeof message?.['content'] === 'string' ? [message['content']] : content.map((b) => (isRecord(b) && typeof b['text'] === 'string' ? b['text'] : ''));
        for (const text of texts) {
          if (!text.includes('<task-notification>')) continue;
          for (const m of text.matchAll(NOTICE_TOOL)) ended(m[1]!, at);
        }
      }
      if (!own) return;
      // A prompt. In a session's own file Claude Code marks the lines that begin a turn (`turnOrigin`);
      // the rest (a local command's echo, a caveat) ask nothing of the model. Older files have no mark.
      const marked = typeof o['turnOrigin'] === 'string';
      if (marked) sawOrigin = true;
      if (ref.subagent) { setTail('model', at); return; }
      if (marked || (!sawOrigin && o['isMeta'] !== true && o['isCompactSummary'] !== true)) { turnAt = at; setTail('model', at); }
      return;
    }

    if (!own) return;
    if (o['subtype'] === 'turn_duration') setTail('closed', at);
    else if (o['subtype'] === 'api_error') setTail('failed', at);
  };

  /**
   * One line's bytes. `last` is what is left at the end of the file with no line end: the line being
   * written as this read it, or a whole line whose end has not landed. That one is always parsed (it
   * is one line, and it is where the conversation stands), and when it will not parse it is counted
   * as half-written, not as damage.
   */
  const line = (bytes: Buffer, offset: number, last: boolean): void => {
    if (bytes.length === 0) return;
    stats.lines++;
    if (!last) {
      const isAssistant = bytes.indexOf(N_ASSISTANT) >= 0;
      const isSystem = !isAssistant && bytes.indexOf(N_SYSTEM) >= 0;
      if (!isAssistant && !isSystem) {
        if (bytes.indexOf(N_USER) < 0) return;
        // A tool's answer is most of a transcript, and is decoded only when it answers a call being waited for.
        if (bytes.indexOf(N_ANSWER) >= 0 && !waitedFor(bytes)) { skipped = { offset, length: bytes.length }; return; }
      }
    }
    let parsed: unknown;
    try { parsed = JSON.parse(bytes.toString('utf8')); } catch {
      // The last line with no end is the line being written. Anywhere else, a line of the conversation was lost.
      if (last) stats.partial++; else { stats.malformed++; hole(); }
      return;
    }
    stats.parsed++;
    if (isRecord(parsed)) take(parsed);
  };

  let cut = false;
  const handle = await fs.open(ref.file);
  try {
    const chunk = Buffer.allocUnsafe(chunkBytes);
    const size = ref.size;
    let position = 0;
    /** The start of a line that has not ended yet: copies, because `chunk` is used again. */
    let carry: Buffer[] = [];
    let carried = 0;
    /** Inside a line too long to hold: everything up to its end is let go. */
    let dropping = false;
    while (position < size && !stop) {
      if (opts.deadline !== undefined && clock() > opts.deadline) { cut = true; break; }
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunkBytes, size - position), position);
      if (bytesRead <= 0) break;
      const began = performance.now();
      stats.bytes += bytesRead;
      const view = chunk.subarray(0, bytesRead);
      let start = 0;
      while (!stop) {
        const end = view.indexOf(10, start);
        if (end < 0) break;
        if (dropping) dropping = false;
        else if (carried) {
          carry.push(view.subarray(start, end));
          line(Buffer.concat(carry), position + start - carried, false);
        } else line(view.subarray(start, end), position + start, false);
        carry = [];
        carried = 0;
        start = end + 1;
      }
      if (!stop && start < bytesRead && !dropping) {
        if (carried + (bytesRead - start) > maxLine) { stats.oversized++; stats.lines++; hole(); dropping = true; carry = []; carried = 0; }
        else { carry.push(Buffer.from(view.subarray(start))); carried += bytesRead - start; }
      }
      position += bytesRead;
      const held = performance.now() - began;
      if (held > stats.heldMs) stats.heldMs = held;
    }
    // What is left has no end: the line being written as this was read, or a file that ends without one.
    if (!cut && !stop && carried) line(Buffer.concat(carry), position - carried, true);

    // The newest line may be an answer that was never decoded. Where the conversation stands is its
    // last line, so that one is read after all: one line, and only its time is taken.
    const pending = skipped as { offset: number; length: number } | null;
    if (!cut && pending && pending.length <= maxLine) {
      const bytes = Buffer.allocUnsafe(pending.length);
      const { bytesRead } = await handle.read(bytes, 0, pending.length, pending.offset);
      if (bytesRead === pending.length) {
        let parsed: unknown = null;
        try { parsed = JSON.parse(bytes.toString('utf8')); } catch { parsed = null; }
        if (isRecord(parsed) && parsed['type'] === 'user') { stats.parsed++; take(parsed); }
      }
    }
  } finally {
    await handle.close().catch(() => undefined);
  }

  // A tool's answer is in, but calls made beside it are still out: it stands at a tool, not at the model.
  if (facts.tail === 'model' && (writes.size || commands.size)) {
    let outstanding = false;
    for (const w of writes.values()) if (w.at >= turnAt && w.at <= facts.tailAt) outstanding = true;
    for (const c of commands.values()) if (c.at >= turnAt && c.at <= facts.tailAt) outstanding = true;
    if (outstanding) facts.tail = 'tool';
  }
  for (const w of writes.values()) for (const path of w.paths) facts.writes.push({ path, at: w.at });
  for (const c of commands.values()) facts.commands.push({ from: c.at });
  if (cwd) facts.cwd = normalisePath(cwd);
  if (cut) facts.partial = true;
  // When it was at work: sorted, and joined once more (lines are not written in perfect order of time).
  if (stretches.length) {
    stretches.sort((x, y) => x[0] - y[0]);
    const active: TranscriptSpan[] = [];
    for (const [a, b] of stretches) {
      const last = active[active.length - 1];
      if (last && a <= (last.to ?? last.from) + JOIN_MS) { if (b > (last.to ?? last.from)) last.to = b; } else active.push(b > a ? { from: a, to: b } : { from: a });
    }
    facts.active = active;
  }
  // A background command with no end on record: it may have run on, to the end of the window for all this file says.
  if (background.size) { facts.maybe ??= []; for (const at of background.values()) facts.maybe.push({ from: at }); }
  // And a line that could not be read may have been one: from the last time the file gave before it.
  if (holeAt !== null) (facts.maybe ??= []).push({ from: holeAt });
  return { facts, stats, cut, later };
}

/* ────────────────────────── reading all of them ────────────────────────── */

/** What was read last time, by file: a transcript that has not changed is not read again. */
export type TranscriptCache = Map<string, { size: number; mtime: number; from: number; to: number; read: TranscriptRead }>;

export interface TranscriptSweepOptions extends TranscriptReadOptions {
  root?: string;
  cache?: TranscriptCache;
  /**
   * Read the OLDER transcripts too: those last written before `from`, back to this time (ms since
   * epoch; 0 for all of them). Nothing they DID is kept (it is before the window); what one may have
   * left RUNNING is (`TranscriptFacts.maybe`). Absent: only what was written in the window is read,
   * and a command sent to the background before it is not seen at all.
   */
  olderFrom?: number;
}

export interface TranscriptSweep {
  facts: TranscriptFacts[];
  root: TranscriptListing['root'];
  /**
   * Transcripts found; those listed to be read (written in the window, and the older ones asked for);
   * read now; taken from the cache; and, of the window's own, those that failed and those not reached in time.
   */
  found: number;
  listed: number;
  read: number;
  reused: number;
  failed: number;
  late: number;
  unreadable: number;
  /** Of those listed, the OLDER ones (last written before the window); and how many of them were not read to their end (not reached, cut short, would not open). */
  older: number;
  olderUnread: number;
  /**
   * For each transcript written in the window that was NOT read to its end (not reached in time, cut
   * short, would not open): when it was last written, ms since epoch. What its session did up to then
   * is not known, and nothing that depends on it may be claimed (workbench-since-build.ts `SinceSight`).
   */
  unread: number[];
  /** Summed over what was read now. `heldMs` is the longest of them. */
  stats: TranscriptStats;
  listMs: number;
  readMs: number;
}

/**
 * Every transcript written in the window, newest first, until the deadline; and then, when
 * `olderFrom` asks for them, the older ones, newest first, through the same deadline. One at a time:
 * the parsing is this thread's either way, and the disk is not asked for eight files at once.
 */
export async function readTranscripts(opts: TranscriptSweepOptions): Promise<TranscriptSweep> {
  const fs = opts.fs ?? nodeTranscriptFs;
  const clock = opts.clock ?? Date.now;
  const began = performance.now();
  const olderFrom = typeof opts.olderFrom === 'number' && Number.isFinite(opts.olderFrom) && opts.olderFrom < opts.from ? opts.olderFrom : null;
  const listing = await listTranscripts(opts.root ?? claudeProjectsDir(), { since: olderFrom ?? opts.from, fs });
  const listed = performance.now();
  // The same second of slack `listTranscripts` gives: a file's time and a line's time are two clocks.
  const isOlder = (ref: TranscriptRef): boolean => ref.mtime < opts.from - 1000;
  const order = olderFrom === null ? listing.files : [...listing.files.filter((ref) => !isOlder(ref)), ...listing.files.filter(isOlder)];
  const sweep: TranscriptSweep = {
    facts: [], root: listing.root, found: listing.found, listed: order.length, read: 0, reused: 0, failed: 0, late: 0, unreadable: listing.unreadable,
    older: order.filter(isOlder).length, olderUnread: 0, unread: [],
    stats: { bytes: 0, lines: 0, parsed: 0, malformed: 0, partial: 0, oversized: 0, untimed: 0, refused: 0, heldMs: 0 },
    listMs: listed - began, readMs: 0
  };
  const cache = opts.cache;
  const seen = new Set<string>();
  for (const ref of order) {
    seen.add(ref.file);
    const old = isOlder(ref);
    const kept = cache?.get(ref.file);
    if (kept && kept.size === ref.size && kept.mtime === ref.mtime && kept.from <= opts.from && !kept.read.cut && (kept.to === opts.to || (kept.to <= opts.to && !kept.read.later))) {
      sweep.facts.push(kept.read.facts);
      sweep.reused++;
      continue;
    }
    /** Not read to its end. Of the window's own: when it was last written. Of an older one: only that there is one. */
    const unread = (why: 'late' | 'failed'): void => {
      if (old) { sweep.olderUnread++; return; }
      sweep[why]++;
      sweep.unread.push(ref.mtime);
    };
    if (opts.deadline !== undefined && clock() > opts.deadline) { unread('late'); continue; }
    try {
      const read = await readTranscript(ref, { ...opts, fs, clock });
      sweep.facts.push(read.facts);
      sweep.read++;
      if (read.cut) unread('late');
      else cache?.set(ref.file, { size: ref.size, mtime: ref.mtime, from: opts.from, to: opts.to, read });
      const s = sweep.stats, r = read.stats;
      s.bytes += r.bytes; s.lines += r.lines; s.parsed += r.parsed; s.malformed += r.malformed; s.partial += r.partial;
      s.oversized += r.oversized; s.untimed += r.untimed; s.refused += r.refused;
      if (r.heldMs > s.heldMs) s.heldMs = r.heldMs;
    } catch {
      unread('failed');
    }
  }
  if (cache) for (const file of [...cache.keys()]) if (!seen.has(file)) cache.delete(file);
  sweep.readMs = performance.now() - listed;
  return sweep;
}
