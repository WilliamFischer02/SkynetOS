import { app, BrowserWindow } from 'electron';
import { existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardNode } from '@shared/types.js';
import type { ConsoleAgent } from '@shared/agent-state.js';
import { agentKey } from '@shared/console.js';
import { agentFeed, agentStatus, sendToAgent, writeAgent } from './agent-pty.js';
import { skynetRoot } from './target-resolver.js';
import { listSessions, startSession, stopSession } from './session-manager.js';

/**
 * The console's smoke run: `npm run smoke:console [outDir]`.
 *
 * Proof, not a claim. It opens the console window and drives REAL embedded Claude Code sessions
 * through what the console promises, photographing each step:
 *
 *   1. a session starts, works and finishes, and the hooks say so;
 *   2. a second prompt is pasted into it, and its conversation feed has both turns;
 *   3. the loadout and the comms server are attached: the session calls `agent_roster`
 *      (answering the permission prompt if Claude Code raises one);
 *   4. a file is uploaded in pieces and lands where the console says;
 *   5. the PR and CI queue reads this repository through `gh`;
 *   6. a group chat with two members gets one message, and both replies are posted back;
 *   7. the same console, over the remote bridge, in an iPhone-sized and an iPad-sized window.
 *
 * The sessions are probes, not William's agents: bound to this repo's folder (real, and already
 * trusted by Claude Code), on a board id no board file has (`smoke`), so no chip's remembered
 * conversation is touched, and on Haiku with one-line prompts. They are in the roster only during
 * this run. The group it makes is removed again, and its post file with it.
 */

export const SMOKE_BOARD = 'smoke';
const PROBES = [
  { id: 'smoke_probe', name: 'SMOKE PROBE', designator: 'T0' },
  { id: 'smoke_probe_b', name: 'SMOKE ECHO', designator: 'T1' }
] as const;

export function consoleSmokeRequested(): boolean {
  return Boolean(process.env['SKYNET_SMOKE_DIR']) && Boolean(process.env['SKYNET_SMOKE_CONSOLE']);
}

/** The node behind a probe's roster row. Null for anything that is not a probe in a smoke run. */
export function smokeNode(boardId: string, nodeId: string): BoardNode | null {
  if (!consoleSmokeRequested() || boardId !== SMOKE_BOARD) return null;
  const probe = PROBES.find((p) => p.id === nodeId);
  if (!probe) return null;
  return {
    id: probe.id,
    kind: 'agent.code',
    name: probe.name,
    designator: probe.designator,
    pos: { x: 0, y: 0 },
    cwd: skynetRoot().replace(/\\/g, '/'),
    model: 'haiku',
    briefing: 'none',
    resume: false
  } as unknown as BoardNode;
}

/** The probes' roster rows, shown only while a console smoke run is going. */
export function smokeRosterEntries(): ConsoleAgent[] {
  if (!consoleSmokeRequested()) return [];
  return PROBES.map((probe) => ({
    boardId: SMOKE_BOARD,
    boardName: 'SMOKE',
    nodeId: probe.id,
    name: probe.name,
    designator: probe.designator,
    cwd: skynetRoot(),
    resolves: true,
    problem: null,
    provisional: false,
    main: false,
    model: 'auto',
    effort: 'auto',
    stacks: ['electron-ts'],
    boardCwd: skynetRoot(),
    moved: false,
    extraDirs: [],
    outsideRoots: false
  }));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function shot(win: BrowserWindow, dir: string, name: string): Promise<void> {
  // An occluded window stops painting (Chromium's native occlusion), and capturePage then returns
  // the last frame it drew: the first run's pictures all showed the roster. Bring it to the front.
  win.moveTop();
  win.webContents.invalidate();
  await sleep(350);
  const image = await win.webContents.capturePage();
  writeFileSync(join(dir, name), image.toPNG());
  console.log(`[console-smoke] wrote ${name}`);
}

function click(win: BrowserWindow, selector: string, text: string): Promise<boolean> {
  return win.webContents.executeJavaScript(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((t) => (t.textContent || '').includes(${JSON.stringify(text)}));
    if (!el) return false;
    el.click();
    return true;
  })()`) as Promise<boolean>;
}

export async function runConsoleSmoke(win: BrowserWindow, dir: string): Promise<void> {
  const log: string[] = [];
  const failures: string[] = [];
  const say = (line: string): void => { log.push(line); console.log(`[console-smoke] ${line}`); };
  const check = (ok: boolean, what: string): void => { say(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failures.push(what); };

  /** Wait until the session has finished `turns` turns, answering a permission prompt if one appears. */
  const untilTurns = async (sessionId: string, turns: number, ms: number): Promise<string[]> => {
    const seen: string[] = [];
    const deadline = Date.now() + ms;
    let answered = 0;
    for (;;) {
      const status = agentStatus(sessionId);
      const phase = status?.phase ?? 'none';
      if (seen[seen.length - 1] !== phase) seen.push(phase);
      if ((status?.turns ?? 0) >= turns && phase === 'done') return seen;
      if (phase === 'needs-input' && answered < 3) {
        answered++;
        await sleep(900);
        await shot(win, dir, `console-needs-you-${answered}.png`);
        say(`answering a prompt (${status?.detail})`);
        // Claude Code's own trust question highlights NO: William's "yes" is Down, then Enter.
        if (/TRUST A FOLDER/.test(status?.detail ?? '')) { writeAgent(sessionId, '\x1b[B'); await sleep(400); }
        writeAgent(sessionId, '\r');
        await sleep(1500);
      }
      if (phase === 'ended' || phase === 'error') return seen;
      if (Date.now() > deadline) { seen.push('TIMEOUT'); return seen; }
      await sleep(250);
    }
  };

  let groupId: string | null = null;
  const started: string[] = [];
  try {
    mkdirSync(dir, { recursive: true });
    await sleep(2500);
    const tabs = await win.webContents.executeJavaScript(`document.querySelectorAll('.cx-tab').length`) as number;
    const prime = await win.webContents.executeJavaScript(`(document.querySelector('.cx-tab.prime .cx-tab-name') || {}).textContent || ''`) as string;
    say(`roster drawn: ${tabs} tabs; main agent: ${prime || '(none)'}`);
    check(tabs > 0, 'the roster is drawn');
    await shot(win, dir, 'console-01-roster.png');

    // 1. one real session, start to finish.
    const first = await startSession(SMOKE_BOARD, smokeNode(SMOKE_BOARD, PROBES[0].id)!, {
      embedded: true, fresh: true, prompt: 'Reply with the single word OK and nothing else. Do not use any tools.'
    });
    if (!first.ok) throw new Error(`the probe session did not start: ${first.error}`);
    const a = first.session.id;
    started.push(a);
    await sleep(1200);
    say(`probe tab selected: ${await click(win, '.cx-tab', 'SMOKE PROBE')}`);
    const phases = await untilTurns(a, 1, 120_000);
    say(`phases: ${phases.join(' → ')}`);
    check(agentStatus(a)?.phase === 'done' && /OK/.test(agentStatus(a)?.lastMessage ?? ''), 'a session starts, works and reports DONE with its reply');

    // 2. the console's own SEND, and the conversation feed.
    check(sendToAgent(a, ['Reply with the single word AGAIN and nothing else.', 'Do not use any tools.'].join('\n')).ok, 'a follow-up prompt is accepted');
    await untilTurns(a, 2, 90_000);
    const feed = agentFeed(a);
    say(`feed: ${feed.map((e) => `${e.role}:${e.text.slice(0, 24).replace(/\s+/g, ' ')}`).join(' | ')}`);
    check(feed.some((e) => e.role === 'assistant' && /AGAIN/.test(e.text)) && feed.some((e) => e.role === 'user'), 'the conversation feed has the prompt and both replies');
    await click(win, '.cx-view', 'CHAT');
    await sleep(700);
    await shot(win, dir, 'console-02-chat.png');

    // 3. the loadout and the comms server are really attached.
    sendToAgent(a, 'Call the agent_roster tool from the skynet-comms MCP server, then reply with exactly: ROSTER <the number of agents it listed>. If you have no such tool, reply exactly: NO TOOL.');
    await untilTurns(a, 3, 150_000);
    const roster = agentStatus(a)?.lastMessage ?? '';
    say(`comms reply: ${JSON.stringify(roster)}`);
    check(/ROSTER\s+\d+/.test(roster), 'a session can call the skynet-comms agent_roster tool');
    sendToAgent(a, 'Without using any tools: is a skill named verify-before-done listed among your available skills? Reply exactly SKILL YES or SKILL NO.');
    await untilTurns(a, 4, 90_000);
    const skill = agentStatus(a)?.lastMessage ?? '';
    say(`skills reply: ${JSON.stringify(skill)}`);
    check(/SKILL YES/.test(skill), 'the skynet-kit skills plugin is loaded');
    await click(win, '.cx-view', 'KIT');
    await sleep(900);
    await shot(win, dir, 'console-03-kit.png');

    const { receiveUpload, ciFor, saveGroup, removeGroup, postToGroup, groupFeed, openRequests, answerRequest, setFoldersFor } = await import('./console-extras.js');

    // 3b. slice 3: an agent asks for a folder, William grants it, and the agent is told.
    const wanted = join(dir, 'granted-folder').replace(/\\/g, '/');
    mkdirSync(wanted, { recursive: true });
    writeFileSync(join(wanted, 'marker.txt'), 'MARKER-7421', 'utf8');
    sendToAgent(a, `Call the skynet-comms tool request_access with kind "folder", what "${wanted}" and why "smoke test". Then reply with exactly: ASKED`);
    const turnsBefore = agentStatus(a)?.turns ?? 0;
    await untilTurns(a, turnsBefore + 1, 120_000);
    const asked = openRequests().filter((r) => r.sessionId === a);
    say(`requests: ${JSON.stringify(asked.map((r) => [r.kind, r.what, r.why]))}`);
    check(asked.length === 1 && asked[0]!.kind === 'folder' && asked[0]!.what.toLowerCase() === wanted.toLowerCase(), 'an agent can ask for a folder, and the request is waiting on William');
    await click(win, '.cx-view', 'CHAT');
    await sleep(900);
    await shot(win, dir, 'console-03b-request.png');
    if (asked[0]) {
      const granted = answerRequest(asked[0].id, true, '');
      const { agentPrefs } = await import('./console-prefs.js');
      const has = (agentPrefs(SMOKE_BOARD, PROBES[0].id).addDirs ?? []).some((d) => d.toLowerCase() === wanted.toLowerCase());
      check(granted.ok && has && openRequests().every((r) => r.id !== asked[0]!.id), 'granting it saves the folder for this machine and closes the request');
      // The agent was at rest, so it is restarted with the folder attached, holding the answer.
      let b = '';
      for (let i = 0; i < 80 && !b; i++) {
        await sleep(250);
        b = listSessions().find((s) => s.boardId === SMOKE_BOARD && s.nodeId === PROBES[0].id && s.id !== a && s.mode === 'embedded' && s.state === 'running')?.id ?? '';
      }
      check(Boolean(b) && agentStatus(a)?.phase === 'ended', 'a granted folder restarts the agent on a new session');
      if (!b) throw new Error('the probe was not restarted after the grant');
      started.push(b);
      await untilTurns(b, 1, 120_000);
      say(`after the grant: ${JSON.stringify(agentStatus(b)?.lastMessage?.slice(0, 160))}`);
      await click(win, '.cx-tab', 'SMOKE PROBE');
      await click(win, '.cx-view', 'TERMINAL');
      await sleep(1500);
      await shot(win, dir, 'console-03c-granted-terminal.png');
      sendToAgent(b, `Read the file ${wanted}/marker.txt and reply with exactly its contents and nothing else.`);
      await untilTurns(b, 2, 120_000);
      const read = agentStatus(b)?.lastMessage ?? '';
      say(`read from the granted folder: ${JSON.stringify(read.slice(0, 80))}`);
      check(/MARKER-7421/.test(read), 'the agent can read from the folder it was granted');
    }
    await click(win, '.cx-view', 'FOLDERS · FIX');
    await sleep(900);
    await shot(win, dir, 'console-03d-fix.png');
    const refused = setFoldersFor(SMOKE_BOARD, PROBES[0].id, { cwd: 'C:/this/folder/does/not/exist' });
    check(!refused.ok && /NOT A FOLDER/.test(refused.error ?? ''), 'a folder that is not on this machine is refused, not saved');
    // Leave William's preferences as they were: the probe keeps no folders.
    setFoldersFor(SMOKE_BOARD, PROBES[0].id, { cwd: null, addDirs: [] });

    // 4. an upload, in two pieces.
    const one = receiveUpload({ id: 'smokeupload01', name: '..\\..\\evil name?.txt', index: 0, last: false, data: Buffer.from('hello ').toString('base64') });
    const two = receiveUpload({ id: 'smokeupload01', name: 'ignored', index: 1, last: true, data: Buffer.from('world').toString('base64') });
    const landed = two.path && existsSync(two.path) ? statSync(two.path).size : -1;
    say(`upload: ${JSON.stringify(one)} then ${JSON.stringify(two)} (${landed} bytes)`);
    check(one.ok && two.ok && landed === 11 && /console-uploads/.test(two.path ?? '') && !/\.\./.test(two.path ?? ''), 'an upload lands under console-uploads with a safe name');
    if (two.path) { try { unlinkSync(two.path); } catch { /* leave it */ } }

    // 5. the PR and CI queue, through gh.
    const { consoleRoster } = await import('./console-window.js');
    const ci = await ciFor(consoleRoster().find((r) => r.nodeId === PROBES[0].id), true);
    say(`ci: repo ${ci.repo} · ${ci.prs.length} open PRs · ${ci.runs.length} runs · error ${ci.error}`);
    check(ci.repo !== null || ci.error !== null, 'the queue answers with a repository or a reason in words');
    await click(win, '.cx-view', 'PR · CI');
    await sleep(2500);
    await shot(win, dir, 'console-04-ci.png');

    // 6. a group chat: one message, two members, two replies.
    const group = saveGroup({ name: 'SMOKE GROUP', members: PROBES.map((p) => agentKey(SMOKE_BOARD, p.id)) });
    if (!group.ok || !group.group) throw new Error(`the group was not saved: ${group.error}`);
    groupId = group.group.id;
    const posted = await postToGroup(groupId, 'Each of you: reply with exactly one line, "HERE <your agent name>". Do not use any tools.');
    say(`group post: ${JSON.stringify(posted)}`);
    for (const s of listSessions()) if (s.boardId === SMOKE_BOARD && !started.includes(s.id)) started.push(s.id);
    const groupDeadline = Date.now() + 150_000;
    while (groupFeed(groupId).filter((p) => p.from !== 'william' && p.from !== 'skynet').length < 2 && Date.now() < groupDeadline) await sleep(400);
    const posts = groupFeed(groupId);
    say(`group feed: ${posts.map((p) => `${p.fromName}: ${p.text.slice(0, 40).replace(/\s+/g, ' ')}`).join(' | ')}`);
    check(posted.delivered === 2 && posts.filter((p) => /HERE/.test(p.text) && p.from !== 'william').length === 2, 'a group message reaches both members and both replies are posted back');
    await sleep(1200);
    say(`group tab selected: ${await click(win, '.cx-tab.group', 'SMOKE GROUP')}`);
    await sleep(1200);
    await shot(win, dir, 'console-05-group.png');
    await click(win, '.cx-top-actions .cx-btn', 'QUEUE');
    await sleep(6000);
    await shot(win, dir, 'console-06-queue.png');

    // 7. the same console on a phone and a tablet, over the remote bridge.
    try {
      const { startRemoteForSmoke } = await import('./remote.js');
      const { callAsRemote } = await import('../ipc.js');
      const remote = await startRemoteForSmoke(callAsRemote);
      const sizes: [string, number, number, string][] = [
        ['console-10-iphone', 390, 844, `#pair=${remote.code}`],
        ['console-11-ipad', 820, 1180, '']
      ];
      for (const [name, width, height, hash] of sizes) {
        const device = new BrowserWindow({
          width, height, show: false, useContentSize: true,
          webPreferences: { partition: 'remote-smoke-console', contextIsolation: true, nodeIntegration: false, sandbox: true }
        });
        await device.loadURL(`http://127.0.0.1:${remote.port}/${hash}`);
        device.webContents.setZoomFactor(1);
        device.showInactive();
        let drawn = false;
        for (let i = 0; i < 60 && !drawn; i++) {
          await sleep(250);
          drawn = await device.webContents.executeJavaScript(`document.querySelectorAll('.cx-tab').length > 0`) as boolean;
        }
        const head = await device.webContents.executeJavaScript(
          `({ icon: !!document.querySelector('link[rel="apple-touch-icon"]'), manifest: !!document.querySelector('link[rel="manifest"]'), compact: document.documentElement.classList.contains('compact'), remote: document.documentElement.classList.contains('remote'), overflow: document.documentElement.scrollWidth > window.innerWidth + 1 })`
        ) as { icon: boolean; manifest: boolean; compact: boolean; remote: boolean; overflow: boolean };
        say(`${name}: drawn ${drawn} ${JSON.stringify(head)}`);
        check(drawn && head.icon && head.manifest && head.remote && !head.overflow, `${name}: the console draws over the bridge, with its home-screen icon and manifest, and nothing spills sideways`);
        await shot(device, dir, `${name}-a-rail.png`);
        await click(device, '.cx-tab', 'SMOKE PROBE');
        await sleep(1500);
        await shot(device, dir, `${name}-b-chat.png`);
        await click(device, '.cx-view', 'TERMINAL');
        await sleep(2000);
        await shot(device, dir, `${name}-c-terminal.png`);
        const small = await device.webContents.executeJavaScript(
          `[...document.querySelectorAll('.cx-root button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && document.documentElement.classList.contains('compact') && (r.height < 30 || r.width < 30); }).map((b) => (b.textContent || b.getAttribute('aria-label') || '?').trim().slice(0, 16))`
        ) as string[];
        say(`${name}: controls under 30 px: ${JSON.stringify(small)}`);
        device.destroy();
      }
      // The icon and the manifest are served as files, before any pairing: iOS fetches them unauthenticated.
      for (const file of ['app-icon-180.png', 'manifest.webmanifest']) {
        const res = await fetch(`http://127.0.0.1:${remote.port}/${file}`);
        check(res.ok, `${file} is served (${res.status} ${res.headers.get('content-type')})`);
      }
      await remote.close();
    } catch (err) {
      check(false, `the remote capture ran (${(err as Error).message})`);
    }

    void removeGroup;
  } catch (err) {
    failures.push((err as Error).message);
    say(`FAILED: ${(err as Error).message}`);
  } finally {
    try {
      if (groupId) {
        const { removeGroup } = await import('./console-extras.js');
        removeGroup(groupId);
        try { unlinkSync(join(app.getPath('userData'), 'console-groups', `${groupId}.jsonl`)); } catch { /* never written */ }
      }
    } catch { /* the group stays; it can be removed in the console */ }
    for (const id of started) stopSession(id);
    await sleep(1200);
    say(failures.length ? `RESULT: ${failures.length} FAILED — ${failures.join(' · ')}` : 'RESULT: ALL PASSED');
    writeFileSync(join(dir, 'console-smoke.log'), log.join('\n') + '\n', 'utf8');
    app.exit(failures.length ? 1 : 0);
  }
}
