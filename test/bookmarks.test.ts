import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { DatabaseSync as Database } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import {
  chromiumBookmarkFiles,
  firefoxPlacesFile,
  firefoxProfileDirs,
  loadBookmarks,
  parseChromiumBookmarks,
  readFirefoxCopy,
  readPlaces
} from '../src/main/services/bookmarks.js';
import { Phrasebook } from '../src/main/services/phrasebook.js';
import { PHRASEBOOK_CAP } from '../packages/shared/phrasebook.js';
import { mergeCatalogue, matchCatalogue } from '../packages/shared/desktop.js';

/**
 * Bookmarks by voice (docs/11 § Desktop control): Firefox's places.sqlite read from a COPY,
 * read-only, with node:sqlite. Every database here is a fixture built by the test, shaped like
 * William's (2026-11-11: the toolbar folder "【 vids & streams 】" holds STREAM MANAGER, WORK holds
 * EMAIL HUB, CALENDAR and My DOR), never his real file.
 */

const root = mkdtempSync(join(tmpdir(), 'skynet-bookmarks-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TWITCH = 'https://dashboard.twitch.tv/u/bingusthewizard/stream-manager';

/** A places.sqlite with Firefox's tables and roots. `wal` keeps the writer open with everything in the WAL. */
function makePlaces(file: string, opts: { wal?: boolean } = {}): Database {
  // getBuiltinModule: vitest's loader does not resolve the newer node:sqlite builtin by import.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(file);
  if (opts.wal) {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA wal_autocheckpoint = 0');
  }
  db.exec(`
    CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
    CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, guid TEXT);
  `);
  const place = db.prepare('INSERT INTO moz_places (id, url, title) VALUES (?, ?, ?)');
  place.run(1, TWITCH, 'Stream Manager - Twitch');
  place.run(2, 'https://mail.example.com/hub', 'Inbox');
  place.run(3, 'https://calendar.example.com/', 'Calendar');
  place.run(4, 'https://dor.example.com/', 'DOR');
  place.run(5, 'javascript:alert(1)', 'bookmarklet');
  place.run(6, 'https://untitled.example.com/', 'Page Title Only');
  place.run(7, 'place:sort=8', 'Most Visited');
  const mark = db.prepare('INSERT INTO moz_bookmarks (id, type, fk, parent, position, title, guid) VALUES (?, ?, ?, ?, ?, ?, ?)');
  mark.run(1, 2, null, 0, 0, '', 'root________');
  mark.run(2, 2, null, 1, 0, 'menu', 'menu________');
  mark.run(3, 2, null, 1, 1, 'toolbar', 'toolbar_____');
  mark.run(4, 2, null, 1, 2, 'tags', 'tags________');
  mark.run(5, 2, null, 1, 3, 'unfiled', 'unfiled_____');
  mark.run(10, 2, null, 3, 0, '【\ufeff vids & streams 】', 'vidsandstrms');
  mark.run(11, 2, null, 3, 1, '💻 【\ufeff ＷＯＲＫ】', 'workfolder01');
  mark.run(12, 2, null, 4, 0, 'Calendar', 'tagcalendar1');
  mark.run(20, 1, 1, 10, 0, 'STREAM MANAGER', 'bm_stream_01');
  mark.run(21, 1, 2, 11, 0, 'EMAIL HUB', 'bm_email_001');
  mark.run(22, 1, 3, 11, 1, 'CALENDAR', 'bm_calendar1');
  mark.run(23, 1, 4, 11, 2, 'My DOR', 'bm_mydor_001');
  mark.run(24, 1, 5, 3, 2, 'bookmarklet', 'bm_js_00001');
  mark.run(25, 1, 3, 12, 0, null, 'tag_entry_01');
  mark.run(26, 3, null, 3, 3, null, 'separator001');
  mark.run(27, 1, 6, 5, 0, null, 'bm_untitled1');
  mark.run(28, 1, 7, 2, 0, 'Most Visited', 'bm_place_001');
  return db;
}

describe('reading places.sqlite', () => {
  it('reads every http(s) bookmark with its folder, read-only, and leaves tags, separators and bookmarklets out', () => {
    const file = join(root, 'plain.sqlite');
    makePlaces(file).close();
    const marks = readPlaces(file);
    expect(marks.map((m) => m.name).sort()).toEqual(['CALENDAR', 'EMAIL HUB', 'My DOR', 'Page Title Only', 'STREAM MANAGER']);
    expect(marks.find((m) => m.name === 'STREAM MANAGER')).toEqual({ name: 'STREAM MANAGER', url: TWITCH, source: 'firefox', folder: '【\ufeff vids & streams 】' });
    expect(marks.find((m) => m.name === 'Page Title Only')?.folder).toBe('Other Bookmarks');
    expect(marks.filter((m) => m.name === 'CALENDAR')).toHaveLength(1);
  });

  it('reads a COPY while the database is held open with everything still in its WAL, and removes the copy', async () => {
    const dir = join(root, 'live');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'places.sqlite');
    const writer = makePlaces(file, { wal: true });
    try {
      expect(readdirSync(dir)).toContain('places.sqlite-wal');
      const temp = join(root, 'userData', 'bookmarks');
      const marks = await readFirefoxCopy(file, temp);
      expect(marks.find((m) => m.name === 'STREAM MANAGER')?.url).toBe(TWITCH);
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      writer.close();
    }
  });

  it('finds the profile Firefox itself uses from profiles.ini', () => {
    const ff = join(root, 'Mozilla', 'Firefox');
    const used = join(ff, 'Profiles', '4ni9fx2h.default-release-1771468778508');
    const old = join(ff, 'Profiles', 'dnsf5c93.default');
    mkdirSync(used, { recursive: true });
    mkdirSync(old, { recursive: true });
    makePlaces(join(used, 'places.sqlite')).close();
    writeFileSync(join(ff, 'profiles.ini'), [
      '[Install308046B0AF4A39CB]', 'Default=Profiles/4ni9fx2h.default-release-1771468778508', 'Locked=1', '',
      '[Profile1]', 'Name=default', 'IsRelative=1', 'Path=Profiles/dnsf5c93.default', 'Default=1', '',
      '[Profile0]', 'Name=default-release', 'IsRelative=1', 'Path=Profiles/4ni9fx2h.default-release-1771468778508', '',
      '[General]', 'StartWithLastProfile=1', 'Version=2'
    ].join('\r\n'));
    expect(firefoxProfileDirs(ff)[0]).toBe(join(ff, 'Profiles/4ni9fx2h.default-release-1771468778508'));
    expect(firefoxPlacesFile(ff)).toBe(join(used, 'places.sqlite'));
    expect(firefoxPlacesFile(join(root, 'nowhere'))).toBeNull();
  });
});

describe('Chrome and Edge', () => {
  const json = JSON.stringify({
    roots: {
      bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [
        { type: 'url', name: 'Studio', url: 'https://studio.example.com/' },
        { type: 'folder', name: 'Streams', children: [{ type: 'url', name: 'OBS remote', url: 'https://obs.example.com/' }, { type: 'url', name: 'bad', url: 'chrome://settings' }] }
      ] },
      other: { type: 'folder', name: 'Other bookmarks', children: [] }
    }
  });

  it('reads every url node with the folder it sits in', () => {
    expect(parseChromiumBookmarks(json, 'chrome')).toEqual([
      { name: 'Studio', url: 'https://studio.example.com/', source: 'chrome', folder: 'Bookmarks bar' },
      { name: 'OBS remote', url: 'https://obs.example.com/', source: 'chrome', folder: 'Streams' }
    ]);
    expect(parseChromiumBookmarks('not json', 'edge')).toEqual([]);
  });

  it('finds Default and the numbered profiles, and loads every source into one list', async () => {
    const userData = join(root, 'Chrome', 'User Data');
    for (const p of ['Default', 'Profile 2', 'Guest Profile']) {
      mkdirSync(join(userData, p), { recursive: true });
      writeFileSync(join(userData, p, 'Bookmarks'), json);
    }
    expect(chromiumBookmarkFiles(userData).map((f) => relative(userData, f))).toEqual([join('Default', 'Bookmarks'), join('Profile 2', 'Bookmarks')]);
    const load = await loadBookmarks({ firefoxDir: join(root, 'Mozilla', 'Firefox'), chromeDir: userData, tempDir: join(root, 'tmp2') });
    expect(load.counts).toEqual({ firefox: 5, chrome: 4, edge: 0 });
    expect(load.errors).toEqual([]);
    const merged = mergeCatalogue(load.entries);
    expect(matchCatalogue('stream manager', merged)[0]?.entry.url).toBe(TWITCH);
    // The same page from two Chrome profiles is one choice, not two.
    expect(matchCatalogue('obs remote', merged)).toHaveLength(1);
  });
});

describe('the phrasebook file', () => {
  it('appends text-only pairs, replaces a repeated sentence, forgets the last, and survives a reload', () => {
    const file = join(root, 'pb', 'phrasebook.jsonl');
    const book = new Phrasebook(file, 3);
    book.learn('Jarvis, open my stream manager', 'url', TWITCH, new Date('2026-11-11T22:00:00Z'));
    book.learn('fire up the twitch dashboard', 'url', TWITCH, new Date('2026-11-11T22:01:00Z'));
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      { s: 'open stream manager', k: 'url', id: TWITCH, d: '2026-11-11' },
      { s: 'fire up twitch dashboard', k: 'url', id: TWITCH, d: '2026-11-11' }
    ]);
    book.learn('open stream manager', 'node', 'root/n_bot');
    book.learn('open notepad and type hi', 'plan', 'open notepad and type hi');
    book.learn('open calendar', 'url', 'https://calendar.example.com/');
    const again = new Phrasebook(file, 3);
    expect(again.entries().map((e) => e.s)).toEqual(['open stream manager', 'open notepad and type hi', 'open calendar']);
    expect(again.match('open the stream manager')?.entry).toMatchObject({ k: 'node', id: 'root/n_bot' });
    expect(again.forgetLast()?.s).toBe('open calendar');
    expect(new Phrasebook(file, 3).entries()).toHaveLength(2);
    expect(PHRASEBOOK_CAP).toBe(2000);
  });
});
