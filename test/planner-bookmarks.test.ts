import { describe, expect, it } from 'vitest';
import { MAX_PROMPT_CHARS, MAX_PROMPT_BOOKMARKS, bookmarkLines, plannerPrompt, type PlannerInput } from '../packages/shared/planner.js';
import { mergeCatalogue, normalisePlan, type AppEntry, type CatalogueEntry } from '../packages/shared/desktop.js';

/**
 * The planner and the browser (docs/07 § JARVIS Voice, the bookmarks row): a planned `url` step
 * runs only for a catalogued bookmark or a named site, and carries the catalogue's own address;
 * the prompt carries bookmark NAMES that share a word with the sentence, never an address.
 */

const TWITCH = 'https://dashboard.twitch.tv/u/bingusthewizard/stream-manager';
const CATALOGUE = mergeCatalogue([
  { name: 'STREAM MANAGER', url: TWITCH, source: 'firefox', folder: '【\ufeff vids & streams 】' },
  { name: 'CALENDAR', url: 'https://calendar.example.com/', source: 'firefox', folder: 'WORK' },
  { name: 'Calendar', url: 'https://calendar.google.com/', source: 'firefox', folder: 'Mozilla Firefox' }
] as CatalogueEntry[]);
const APPS: AppEntry[] = [
  { name: 'Firefox', path: 'C:/sm/Firefox.lnk', source: 'startmenu' },
  { name: 'Google Chrome', path: 'C:/sm/Google Chrome.lnk', source: 'startmenu' },
  { name: 'Windows PowerShell', path: 'C:/sm/Windows PowerShell.lnk', source: 'startmenu' },
  { name: 'Notepad', path: 'C:/sm/Notepad.lnk', source: 'startmenu' }
];
const CTX = { apps: APPS, monitors: 3, catalogue: CATALOGUE };

describe('normalisePlan: the url step', () => {
  it('keeps a catalogued bookmark, by name or by address, with the catalogue\'s own address, in a browser', () => {
    const out = normalisePlan([
      { kind: 'url', bookmark: 'Stream Manager' },
      { kind: 'url', url: 'HTTPS://DASHBOARD.TWITCH.TV/u/bingusthewizard/stream-manager', browser: 'chrome', monitor: 2 },
      { kind: 'url', url: 'https://www.youtube.com/' }
    ], CTX);
    expect(out.dropped).toEqual([]);
    expect(out.steps).toEqual([
      { kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Firefox' },
      { kind: 'url', url: TWITCH, site: 'Stream Manager', browser: 'Google Chrome', monitor: 2 },
      { kind: 'url', url: 'https://www.youtube.com/', site: 'YouTube', browser: 'Firefox' }
    ]);
  });

  it('drops a dictated or invented address, a near miss, an ambiguous name, and any non-browser, so nothing runs', () => {
    for (const step of [
      { kind: 'url', url: 'https://example.com/' },
      { kind: 'url', url: 'https://dashboard.twitch.tv/u/someoneelse/stream-manager' },
      { kind: 'url', url: 'javascript:alert(1)' },
      { kind: 'url', url: 'file:///C:/Windows/System32/cmd.exe' },
      { kind: 'url', bookmark: 'Stream Manger' },
      { kind: 'url', bookmark: 'calendar' },
      { kind: 'url', bookmark: 'Stream Manager', browser: 'Windows PowerShell' },
      { kind: 'url', bookmark: 'Stream Manager', browser: 'Notepad' },
      { kind: 'url' }
    ]) {
      const out = normalisePlan([{ kind: 'launch', app: 'notepad' }, step], CTX);
      expect(out.dropped, JSON.stringify(step)).toHaveLength(1);
    }
  });

  it('without a catalogue, opens only the named sites', () => {
    expect(normalisePlan([{ kind: 'url', url: 'https://www.youtube.com/' }], { apps: APPS, monitors: 1 }).dropped).toEqual([]);
    expect(normalisePlan([{ kind: 'url', url: TWITCH }], { apps: APPS, monitors: 1 }).dropped).toHaveLength(1);
  });
});

describe('the planner prompt: bookmark names, never addresses', () => {
  const input = (over: Partial<PlannerInput> = {}): PlannerInput => ({
    sentence: 'open my stream manager and put it on the portrait monitor',
    windows: [],
    monitors: [{ index: 1, primary: true, width: 1920, height: 1080, label: 'DISPLAY3' }],
    apps: APPS,
    actions: [],
    log: [],
    ...over
  });

  it('lists the bookmarks that share a word with the sentence, and the url step kind, only then', () => {
    const p = plannerPrompt(input({ catalogue: CATALOGUE }));
    expect(p).toContain('# BOOKMARKS');
    expect(p).toContain('"STREAM MANAGER"');
    expect(p).toContain('"kind":"url","bookmark"');
    expect(p).not.toContain('twitch.tv');
    expect(p).not.toContain('calendar.example.com');
    expect(p).not.toContain('"CALENDAR"');
    const none = plannerPrompt(input());
    expect(none).not.toContain('# BOOKMARKS');
    expect(none).not.toContain('"kind":"url"');
    const unrelated = plannerPrompt(input({ sentence: 'open notepad and type hello', catalogue: CATALOGUE }));
    expect(unrelated).not.toContain('# BOOKMARKS');
  });

  it('stays under its budget with a large catalogue, at most eight names', () => {
    const many = mergeCatalogue(Array.from({ length: 2000 }, (_, i) => ({ name: `Stream thing ${i} ${'x'.repeat(80)}`, url: `https://s.example.com/${i}`, source: 'firefox' as const })));
    expect(bookmarkLines('open the stream thing', many)).toHaveLength(MAX_PROMPT_BOOKMARKS);
    expect(plannerPrompt(input({ sentence: 'open the stream thing', catalogue: many })).length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
  });
});
