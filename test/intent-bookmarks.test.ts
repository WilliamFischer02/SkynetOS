import { describe, expect, it } from 'vitest';
import type { BoardEdge, BoardNode } from '../packages/shared/types.js';
import { intentConfidence, resolveIntent, type IntentContext } from '../packages/shared/intent.js';
import {
  CATALOGUE_ACT,
  CATALOGUE_ASK,
  canonicalUrl,
  catalogueKey,
  catalogueLabel,
  isCataloguedUrl,
  matchCatalogue,
  mergeCatalogue,
  parseDesktopCommand,
  parseOpenRequest,
  scoreCatalogue,
  siteCatalogue,
  spokenName,
  type AppEntry,
  type CatalogueEntry
} from '../packages/shared/desktop.js';

/**
 * Bookmarks by voice, and the order problem (docs/12 Part C, fact 3: "open my stream manager in
 * firefox" opened a board node). The catalogue is shaped like William's: the toolbar folder
 * "【 vids & streams 】" holds STREAM MANAGER; WORK holds EMAIL HUB, CALENDAR and My DOR.
 */

const TWITCH = 'https://dashboard.twitch.tv/u/bingusthewizard/stream-manager';
const BOOKMARKS: CatalogueEntry[] = [
  { name: 'STREAM MANAGER', url: TWITCH, source: 'firefox', folder: '【\ufeff vids & streams 】' },
  { name: 'EMAIL HUB', url: 'https://mail.example.com/hub', source: 'firefox', folder: '💻 【\ufeff ＷＯＲＫ】' },
  { name: 'CALENDAR', url: 'https://calendar.example.com/', source: 'firefox', folder: '💻 【\ufeff ＷＯＲＫ】' },
  { name: 'Calendar', url: 'https://calendar.google.com/', source: 'firefox', folder: 'Mozilla Firefox' },
  { name: 'My DOR', url: 'https://dor.example.com/', source: 'firefox', folder: '💻 【\ufeff ＷＯＲＫ】' },
  { name: 'Discord', url: 'https://discord.com/app', source: 'firefox', folder: 'Bookmarks Toolbar' },
  { name: 'YOUTUBE', url: 'https://www.youtube.com/feed/subscriptions', source: 'firefox', folder: '🎞【\ufeffＦＩＬＭ |ＴＶ】' },
  { name: 'Studio', url: 'https://studio.example.com/', source: 'chrome', folder: 'Bookmarks bar' },
  { name: 'bookmarklet', url: 'javascript:alert(1)', source: 'firefox' }
];
const CATALOGUE = mergeCatalogue(BOOKMARKS);

const APPS: AppEntry[] = [
  { name: 'Firefox', path: 'C:/sm/Firefox.lnk', source: 'startmenu' },
  { name: 'Google Chrome', path: 'C:/sm/Google Chrome.lnk', source: 'startmenu' },
  { name: 'Discord', path: 'C:/sm/Discord.lnk', source: 'startmenu' },
  { name: 'Windows PowerShell', path: 'C:/sm/Windows PowerShell.lnk', source: 'startmenu' },
  { name: 'Notepad', path: 'C:/sm/Notepad.lnk', source: 'startmenu' }
];

const NODES: BoardNode[] = [
  { id: 'n_bot', designator: 'U9', kind: 'agent.code', name: 'STREAMERBOT', pos: { x: 2, y: 2 } },
  { id: 'a1_stalker', designator: 'U4', kind: 'agent.code', name: 'THE STALKER', pos: { x: 10, y: 6 } }
] as BoardNode[];
const EDGES: BoardEdge[] = [];

function ctx(over: Partial<IntentContext> = {}): IntentContext {
  return { boardId: 'root', nodes: NODES, edges: EDGES, selectedId: null, actor: 'voice', apps: APPS, monitors: 3, ...over };
}

describe('fact 3: "open my stream manager in firefox"', () => {
  it('is never a board node, even when the board holds no bookmarks: main is asked, which has them', () => {
    const out = resolveIntent('Jarvis, open my stream manager in firefox', ctx());
    expect(out).toMatchObject({ kind: 'unknown', understood: true, plannable: true });
    // Before 2026-11-11 this was { kind: 'view', action: { type: 'open', nodeId: 'n_bot' } }.
    expect(out.kind).not.toBe('view');
  });

  it('with the catalogue, is the bookmark, in Firefox, certain', () => {
    const out = resolveIntent('Jarvis, open my stream manager in firefox', ctx({ catalogue: CATALOGUE }));
    expect(out.kind).toBe('desktop');
    if (out.kind !== 'desktop') return;
    expect(out.plan.steps).toEqual([{ kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Firefox' }]);
    expect(out.plan.source).toBe('voice');
    expect(intentConfidence(out)).toBe(1);
  });

  it('opens in the browser named, and says so when that browser is not installed', () => {
    const chrome = resolveIntent('open stream manager in chrome on two', ctx({ catalogue: CATALOGUE }));
    expect(chrome.kind === 'desktop' && chrome.plan.steps[0]).toEqual({ kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Google Chrome', monitor: 2 });
    const brave = resolveIntent('open stream manager in brave', ctx({ catalogue: CATALOGUE }));
    expect(brave).toMatchObject({ kind: 'unknown', understood: true, say: 'Brave is not in the Start Menu.' });
  });

  it('is the browser\'s when "bookmark" is said, or a folder is named', () => {
    expect(resolveIntent('open the stream manager bookmark', ctx())).toMatchObject({ kind: 'unknown', plannable: true });
    const bookmark = resolveIntent('open the stream manager bookmark', ctx({ catalogue: CATALOGUE }));
    expect(bookmark.kind === 'desktop' && bookmark.plan.steps[0]).toMatchObject({ url: TWITCH });
    const folder = resolveIntent('open stream manager from vids and streams', ctx({ catalogue: CATALOGUE }));
    expect(folder.kind === 'desktop' && folder.plan.steps[0]).toMatchObject({ url: TWITCH });
  });
});

describe('a bookmark against the board', () => {
  it('wins over a node that shares only part of a word', () => {
    const out = resolveIntent('open stream manager', ctx({ catalogue: CATALOGUE }));
    expect(out.kind === 'desktop' && out.plan.steps[0]).toMatchObject({ kind: 'url', url: TWITCH });
  });

  it('a tie with a node is handed to main to ask, never guessed', () => {
    const twin = [...NODES, { id: 'n_sm', kind: 'file.document', name: 'STREAM MANAGER', pos: { x: 4, y: 4 } } as BoardNode];
    expect(resolveIntent('open stream manager', ctx({ catalogue: CATALOGUE, nodes: twin }))).toMatchObject({ kind: 'unknown', plannable: true });
    // "the … node" is the board's, outright.
    expect(resolveIntent('open the stream manager node', ctx({ catalogue: CATALOGUE, nodes: twin }))).toMatchObject({ kind: 'view', action: { type: 'open', nodeId: 'n_sm' } });
  });

  it('a node holding every word said is a rival, asked about, not beaten', () => {
    const pane = [...NODES, { id: 'n_cal', kind: 'panel.calendar', name: 'CALENDAR PANE', pos: { x: 6, y: 6 } } as BoardNode];
    const one = mergeCatalogue([BOOKMARKS[2]!]);
    expect(resolveIntent('open calendar', ctx({ catalogue: one, nodes: pane }))).toMatchObject({ kind: 'unknown', plannable: true });
    expect(resolveIntent('open the calendar pane', ctx({ catalogue: one, nodes: pane }))).toMatchObject({ kind: 'view', action: { type: 'open', nodeId: 'n_cal' } });
  });

  it('a loose match that named no browser is the planner\'s, and never takes a sentence from a node', () => {
    const ae = mergeCatalogue([{ name: 'After Effects', url: 'https://ae.example.com/', source: 'firefox' }]);
    expect(resolveIntent('open my most recent project in after effects', ctx({ catalogue: ae }))).toMatchObject({ kind: 'unknown', plannable: true });
    expect(resolveIntent('open streamer manager', ctx({ catalogue: CATALOGUE }))).toMatchObject({ kind: 'view', action: { type: 'open', nodeId: 'n_bot' } });
  });

  it('leaves the board its nodes, and a program its name', () => {
    expect(resolveIntent('open the stalker', ctx({ catalogue: CATALOGUE }))).toMatchObject({ kind: 'view', action: { type: 'open', nodeId: 'a1_stalker' }, confidence: 1 });
    const discord = resolveIntent('open discord', ctx({ catalogue: CATALOGUE }));
    expect(discord.kind === 'desktop' && discord.plan.steps[0]).toEqual({ kind: 'launch', app: 'Discord' });
    const page = resolveIntent('open discord in firefox', ctx({ catalogue: CATALOGUE }));
    expect(page.kind === 'desktop' && page.plan.steps[0]).toEqual({ kind: 'url', url: 'https://discord.com/app', site: 'Discord', browser: 'Firefox' });
  });

  it('keeps the named sites as they were', () => {
    const yt = resolveIntent('open youtube', ctx({ catalogue: CATALOGUE }));
    expect(yt.kind === 'desktop' && yt.plan.steps[0]).toMatchObject({ kind: 'url', url: 'https://www.youtube.com/', site: 'YouTube' });
    const mail = resolveIntent('open my hotmail in firefox', ctx());
    expect(mail.kind === 'desktop' && mail.plan.steps[0]).toMatchObject({ kind: 'url', site: 'Hotmail', browser: 'Firefox' });
  });

  it('two bookmarks by one name go to main to ask; a folder said with it picks one', () => {
    expect(resolveIntent('open calendar', ctx({ catalogue: CATALOGUE }))).toMatchObject({ kind: 'unknown', plannable: true });
    const work = resolveIntent('open the work calendar', ctx({ catalogue: CATALOGUE }));
    expect(work.kind === 'desktop' && work.plan.steps[0]).toMatchObject({ url: 'https://calendar.example.com/' });
    const inWork = resolveIntent('open calendar in work', ctx({ catalogue: CATALOGUE }));
    expect(inWork.kind === 'desktop' && inWork.plan.steps[0]).toMatchObject({ url: 'https://calendar.example.com/' });
  });

  it('several requests in one sentence still split, bookmarks and programs together', () => {
    const out = resolveIntent('open stream manager in firefox and discord on two', ctx({ catalogue: CATALOGUE }));
    expect(out.kind === 'desktop' && out.plan.steps).toEqual([
      { kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Firefox' },
      { kind: 'launch', app: 'Discord', monitor: 2 }
    ]);
  });

  it('leaves "go to" and "show me" to the board unless a browser is meant', () => {
    expect(resolveIntent('show me the stalker', ctx({ catalogue: CATALOGUE }))).toMatchObject({ kind: 'board' });
    const go = resolveIntent('go to stream manager in firefox', ctx({ catalogue: CATALOGUE }));
    expect(go.kind === 'desktop' && go.plan.steps[0]).toMatchObject({ url: TWITCH });
  });

  it('gives every path a confidence', () => {
    expect(intentConfidence(resolveIntent('what is the weather like', ctx()))).toBe(0);
    expect(intentConfidence(resolveIntent('open streamer', ctx()))).toBeLessThan(1);
    expect(intentConfidence(resolveIntent('undo', ctx()))).toBe(1);
  });
});

describe('the catalogue', () => {
  it('keeps only http(s) bookmarks, once each, after the twelve named sites', () => {
    expect(CATALOGUE.filter((e) => e.source === 'site').map((e) => e.name)).toEqual(siteCatalogue().map((e) => e.name));
    expect(CATALOGUE.some((e) => e.url.startsWith('javascript:'))).toBe(false);
    expect(mergeCatalogue([...BOOKMARKS, ...BOOKMARKS]).length).toBe(CATALOGUE.length);
    expect(siteCatalogue().find((e) => e.name === 'Hotmail')?.keys).toEqual(['hotmail', 'my email']);
  });

  it('opens only a catalogued address, compared in one canonical spelling', () => {
    expect(isCataloguedUrl(TWITCH, CATALOGUE)).toBe(true);
    expect(isCataloguedUrl('HTTPS://DASHBOARD.TWITCH.TV/u/bingusthewizard/stream-manager', CATALOGUE)).toBe(true);
    expect(isCataloguedUrl('https://dashboard.twitch.tv/u/someoneelse/stream-manager', CATALOGUE)).toBe(false);
    expect(isCataloguedUrl('https://www.youtube.com/', CATALOGUE)).toBe(true);
    expect(isCataloguedUrl('javascript:alert(1)', CATALOGUE)).toBe(false);
    expect(canonicalUrl('file:///C:/Windows/System32/cmd.exe')).toBeNull();
  });

  it('matches titles case-, punctuation- and typography-insensitively, and scores a near miss', () => {
    expect(catalogueKey('💻 【\ufeff ＷＯＲＫ】')).toBe('work');
    expect(catalogueKey('the Stream-Manager bookmark')).toBe('stream manager');
    const sm = CATALOGUE.find((e) => e.url === TWITCH)!;
    expect(scoreCatalogue('Stream Manager!', sm)).toBe(100);
    expect(scoreCatalogue('stream manger', sm)).toBeGreaterThanOrEqual(CATALOGUE_ACT);
    const half = scoreCatalogue('manager', sm);
    expect(half).toBeGreaterThanOrEqual(CATALOGUE_ASK);
    expect(half).toBeLessThan(CATALOGUE_ACT);
    expect(scoreCatalogue('stalker', sm)).toBe(0);
    expect(matchCatalogue('calendar', CATALOGUE)).toHaveLength(2);
    expect(matchCatalogue('calendar', CATALOGUE, { folder: 'work' }).map((h) => h.entry.url)).toEqual(['https://calendar.example.com/']);
  });

  it('says a title the way he would', () => {
    expect(spokenName('STREAM MANAGER')).toBe('Stream Manager');
    expect(spokenName('My DOR')).toBe('My DOR');
    expect(spokenName('【\ufeff vids & streams 】')).toBe('vids & streams');
    expect(spokenName('ᴘᴀꜱᴛ ᴡᴏʀᴋ')).toBe('past work');
    expect(catalogueLabel(CATALOGUE.find((e) => e.url === TWITCH)!)).toBe('the Stream Manager bookmark');
    expect(catalogueLabel(CATALOGUE.find((e) => e.url === 'https://calendar.example.com/')!, true)).toBe('the Calendar bookmark in Work');
  });

  it('parses the sentence: the browser, the folder, "bookmark", the monitor, "node"', () => {
    expect(parseOpenRequest('open my stream manager in firefox', { apps: APPS })).toMatchObject({ thing: 'my stream manager', browserNamed: true, browser: { name: 'Firefox' }, saysBookmark: false });
    expect(parseOpenRequest('open the bookmark called stream manager on two', { apps: APPS })).toMatchObject({ thing: 'stream manager', saysBookmark: true, monitor: 2 });
    expect(parseOpenRequest('open stream manager in vids and streams', { apps: APPS, catalogue: CATALOGUE })).toMatchObject({ thing: 'stream manager', folder: 'vids and streams' });
    expect(parseOpenRequest('open my most recent project in after effects', { apps: APPS, catalogue: CATALOGUE })).toMatchObject({ thing: 'my most recent project in after effects', browserNamed: false });
    expect(parseOpenRequest('open the stream manager node', { apps: APPS })?.saysNode).toBe(true);
    expect(parseOpenRequest('open it', { apps: APPS })).toBeNull();
    expect(parseOpenRequest('close firefox', { apps: APPS })).toBeNull();
    // A program is never handed an address: PowerShell is not a browser.
    expect(parseOpenRequest('open stream manager in powershell', { apps: APPS })?.browserNamed).toBe(false);
  });

  it('parseDesktopCommand reaches a bookmark only in a sentence of several clauses', () => {
    expect(parseDesktopCommand('open stream manager', { apps: APPS, monitors: 2, catalogue: CATALOGUE })).toBeNull();
    expect(parseDesktopCommand('open stream manager and notepad on two', { apps: APPS, monitors: 2, catalogue: CATALOGUE })?.steps).toEqual([
      { kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Firefox' },
      { kind: 'launch', app: 'Notepad', monitor: 2 }
    ]);
  });
});
