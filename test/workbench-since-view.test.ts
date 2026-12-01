import { readFileSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import { describe, expect, it } from 'vitest';
import { AGENT_ATLAS, BOX } from '../packages/shared/workbench-agents-view.js';
import { DEED_RULES } from '../packages/shared/workbench-deeds.js';
import { SINCE_FIRST_WINDOW_MS, SINCE_MAX_FILES, SINCE_MAX_SESSIONS, SINCE_MAX_WINDOW_MS, SINCE_VERSION, type SinceFile, type SinceReport, type SinceSession } from '../packages/shared/workbench-since.js';
import {
  SINCE_CUES, SINCE_LEGEND_WORDS, SINCE_RING, SINCE_TIMING, SK, SinceView, clockWords, nothingChanged, packParts, readSinceReport, sinceDeed, sinceLine, sinceWords
} from '../packages/shared/workbench-since-view.js';
import { ANCHOR } from '../src/renderer/hologram/agents-layer.js';
import { SinceLayer } from '../src/renderer/hologram/since-layer.js';
import { DRIVE, fakeGl, insideFrame, testMap, wordsOf } from './workbench-agents-view.helpers.js';

/**
 * "Since you left" (docs/14-WORKBENCH-IDEAS § 18; William, 2026-11-30: the first ten seconds of a
 * visit answer WHAT CHANGED): the sequence, and the layer that draws it, held to what the brief
 * asks. The layer is run against a WebGL2 that draws nothing and remembers what it was handed.
 *
 * Every session and file name in this file is made up for the test.
 */

const HOUR = 3_600_000;
/** 2026-11-30 12:00:00 UTC. */
const NOON = Date.UTC(2026, 10, 30, 12, 0, 0);
const FRAME = 1000 / 60;
const p = (slot: number): string => `c:/test/repo/file-${slot}.ts`;

const file = (path: string, lastAt: number, extra: Partial<SinceFile> = {}): SinceFile => ({ path, who: ['agent'], sessions: ['s1'], edits: 1, lastAt, ...extra });
const session = (id: string, state: SinceSession['state'], extra: Partial<SinceSession> = {}): SinceSession => ({ id, state, turns: 1, files: 1, lastAt: NOON, ...extra });

function reportOf(files: SinceFile[], sessions: SinceSession[], extra: Partial<SinceReport> = {}): SinceReport {
  return {
    v: SINCE_VERSION, from: NOON - 14 * HOUR - 2 * 60_000, to: NOON, first: false, files, sessions,
    totals: { files: files.length, edits: files.reduce((a, f) => a + f.edits, 0), sessions: sessions.length, waiting: sessions.filter((s) => s.state === 'waiting').length, yours: files.filter((f) => f.who.includes('you')).length, created: files.filter((f) => f.created).length, missing: files.filter((f) => f.missing).length },
    truncated: false, ...extra
  };
}

const EMPTY = reportOf([], []);
const OPTS = { cols: 64, tzOffsetMin: 0, unplaced: 0 };
const texts = (r: SinceReport, o: Partial<typeof OPTS> = {}): string[] => sinceWords(r, { ...OPTS, ...o }).map((l) => l.text);

/** `n` changed files on the map, the i-th changed i minutes before noon (so the list, newest first, is in order). */
const many = (n: number): SinceFile[] => Array.from({ length: n }, (_, i) => file(p(i * 7), NOON - (i + 1) * 60_000));

function heapMoved(frames: number, body: (i: number) => void): number {
  for (let i = 0; i < frames; i++) body(i);
  const moves: number[] = [];
  for (let batch = 0; batch < 7; batch++) {
    const before = getHeapStatistics().used_heap_size;
    for (let i = 0; i < frames; i++) body(i);
    moves.push(Math.abs(getHeapStatistics().used_heap_size - before));
  }
  return moves.sort((a, b) => a - b)[3]!;
}

describe('the report, as it arrived: read before any of it is drawn', () => {
  it('takes a good report whole, and keeps only what the contract names', () => {
    const raw = {
      v: 1, from: NOON - HOUR, to: NOON, first: false, truncated: true, note: ' one transcript could not be read ', extra: 'no',
      files: [{ path: 'C:\\Test\\Repo\\A.ts', who: ['agent', 'you', 'ghost'], sessions: ['s1', 7, ''], edits: 3.7, lastAt: NOON - 5, created: true, content: 'never' }],
      sessions: [{ id: 's1', label: ' Builder ', node: 'S1', cwd: 'C:\\Test\\Repo\\', state: 'waiting', turns: 4, files: 2, lastAt: NOON - 1, transcript: 'never' }],
      totals: { files: 312, edits: 900, sessions: 1, waiting: 1, yours: 1, created: 1, missing: 0 }
    };
    const read = readSinceReport(raw);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.report).toEqual({
      v: 1, from: NOON - HOUR, to: NOON, first: false, truncated: true, note: 'one transcript could not be read',
      files: [{ path: 'c:/test/repo/a.ts', who: ['agent', 'you'], sessions: ['s1'], edits: 3, lastAt: NOON - 5, created: true }],
      sessions: [{ id: 's1', label: 'Builder', node: 'S1', cwd: 'c:/test/repo', state: 'waiting', turns: 4, files: 2, lastAt: NOON - 1 }],
      totals: { files: 312, edits: 900, sessions: 1, waiting: 1, yours: 1, created: 1, missing: 0 }
    });
    expect(JSON.stringify(read.report)).not.toMatch(/never|ghost|"extra"/);
  });

  it('a total is never less than what is listed, and a state it does not know claims nothing', () => {
    const read = readSinceReport({ v: 1, from: 0, to: 10, files: [{ path: 'a', who: ['you'], lastAt: 1 }, { path: 'b', who: ['agent'], lastAt: 2 }], sessions: [{ id: 's', state: 'ecstatic' }, { id: 't', state: 'waiting' }], totals: { files: 1, sessions: 0, waiting: 0 } });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.report.totals).toMatchObject({ files: 2, sessions: 2, waiting: 1, edits: 0 });
    expect(read.report.sessions[0]!.state).toBe('unknown');
    expect(read.report.files[0]).toMatchObject({ edits: 1, sessions: [] });
  });

  it('refuses, whole and in words, what cannot be read', () => {
    const ok = { v: 1, from: 0, to: 10, files: [], sessions: [], totals: {} };
    const bad: [unknown, RegExp][] = [
      [null, /NOT A REPORT/], [{ ...ok, v: 3 }, /VERSION 3/], [{ ...ok, to: -5 }, /FROM WHEN TO WHEN/], [{ ...ok, from: 'yesterday' }, /FROM WHEN TO WHEN/],
      [{ ...ok, files: undefined }, /NO LIST OF FILES/], [{ ...ok, sessions: 4 }, /NO LIST OF SESSIONS/], [{ ...ok, totals: undefined }, /NO TOTALS/],
      [{ ...ok, files: [{ who: ['agent'], lastAt: 1 }] }, /FILE 0 HAS NO PATH/], [{ ...ok, files: [{ path: 'a', who: [], lastAt: 1 }] }, /FILE 0 DOES NOT SAY WHO/],
      [{ ...ok, files: [{ path: 'a', who: ['agent'] }] }, /FILE 0 HAS NO TIME/], [{ ...ok, sessions: [{ state: 'running' }] }, /SESSION 0 HAS NO ID/],
      [{ ...ok, files: Array.from({ length: SINCE_MAX_FILES + 1 }, (_, i) => ({ path: `f${i}`, who: ['agent'], lastAt: i })) }, /257 FILES — AT MOST 256/],
      [{ ...ok, sessions: Array.from({ length: SINCE_MAX_SESSIONS + 1 }, (_, i) => ({ id: `s${i}`, state: 'running' })) }, /33 SESSIONS — AT MOST 32/]
    ];
    for (const [raw, why] of bad) {
      const read = readSinceReport(raw);
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.reason).toMatch(why);
    }
  });
});

describe('when, in words', () => {
  it('the time of day he left, in his own zone, and which day', () => {
    expect(clockWords(NOON - HOUR, NOON, 0)).toBe('11:00');
    expect(clockWords(NOON - 18 * HOUR, NOON, 0)).toBe('18:00 YESTERDAY');
    expect(clockWords(NOON - 66 * HOUR, NOON, 0)).toBe('18:00, 3 DAYS AGO');
    // Eight hours west of Greenwich, noon UTC is four in the morning: an hour ago was 03:00, six hours ago yesterday evening.
    expect(clockWords(NOON - HOUR, NOON, -480)).toBe('03:00');
    expect(clockWords(NOON - 6 * HOUR, NOON, -480)).toBe('22:00 YESTERDAY');
    // East of it, the day turns the other way.
    expect(clockWords(NOON - 2 * HOUR - 5 * 60_000, NOON, 600)).toBe('19:55');
    expect(clockWords(NOON - 13 * HOUR, NOON, 600)).toBe('09:00');
    expect(clockWords(NOON, NOON, Number.NaN)).toBe('12:00');
  });
});

describe('the words: the totals first, the waiting first of all', () => {
  const waitingOne = session('aaaaaa111', 'waiting', { label: 'Builder' });
  const full = reportOf(
    [file(p(1), NOON - 60_000), file(p(2), NOON - 120_000, { who: ['you'], sessions: [] }), file(p(3), NOON - 180_000, { who: ['agent', 'you'], created: true, edits: 4 }), file(p(4), NOON - 240_000, { missing: true })],
    [waitingOne, session('bbbbbb222', 'waiting'), session('s3', 'running', { label: 'Reviewer' }), session('s4', 'finished'), session('s5', 'failed'), session('s6', 'unknown')]
  );

  it('says since when and for how long, then who is WAITING by name, then the totals, in that order', () => {
    const lines = sinceWords(full, { ...OPTS, cols: 80 });
    expect(lines.map((l) => l.text)).toEqual([
      'SINCE 21:58 YESTERDAY \u00b7 AWAY 14 H 2 MIN',
      'WAITING ON YOU: BUILDER, UNNAMED BBBBBB',
      '4 FILES CHANGED \u00b7 7 EDITS \u00b7 6 SESSIONS',
      '3 BY AGENTS \u00b7 2 CHANGED ON DISK, NO AGENT ACTIVE \u00b7 1 CREATED \u00b7 1 MISSING',
      '1 RUNNING \u00b7 1 FINISHED \u00b7 1 FAILED \u00b7 1 NOT KNOWN'
    ]);
    expect(lines.map((l) => l.tone)).toEqual(['head', 'alert', 'body', 'body', 'dim']);
  });

  it('never claims more than the machine knows: a change with no agent about is CHANGED ON DISK, NO AGENT ACTIVE, never "you edited"', () => {
    const all = [...texts(full), sinceLine(full, 0), ...Object.values(SINCE_LEGEND_WORDS)].join(' ');
    expect(all).toContain('CHANGED ON DISK, NO AGENT ACTIVE');
    // And the third answer claims an agent was ACTIVE, not that its command wrote the file (restated 2026-11-30).
    expect(SINCE_LEGEND_WORDS.command).toBe('CHANGED ON DISK WHILE AN AGENT WAS ACTIVE, HAND NOT KNOWN');
    expect(all).not.toMatch(/COMMAND RAN|AGENT'S COMMAND/);
    expect(all).not.toMatch(/\bYOU (EDITED|CHANGED|WROTE)\b|\bYOURS\b|BY YOU|YOUR EDITS/);
    const source = readFileSync('packages/shared/workbench-since-view.ts', 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(source).not.toMatch(/'[^']*\b(YOU EDITED|BY YOU|YOUR EDIT)[^']*'/);
  });

  it('names an unnamed session by the start of its real id, and counts the waiting it has no room or no list for', () => {
    const w = (n: number): SinceSession[] => Array.from({ length: n }, (_, i) => session(`sess${i}xxxx`, 'waiting', { label: `Agent number ${i}` }));
    const narrow = texts(reportOf([], w(5)), { cols: 44 });
    expect(narrow[1]).toMatch(/^WAITING ON YOU: AGENT NUMBER 0(, AGENT NUMBER 1)?, \+\d MORE$/);
    expect(narrow[1]!.length).toBeLessThanOrEqual(44);
    // The total says three are waiting and the list names one: the other two are counted.
    const r = reportOf([], [waitingOne]);
    r.totals.waiting = 3;
    r.totals.sessions = 3;
    expect(texts(r)[1]).toBe('WAITING ON YOU: BUILDER, +2 MORE');
    // Waiting, and none listed at all: said in a count.
    const none = reportOf([], []);
    none.totals.waiting = 2;
    none.totals.sessions = 2;
    expect(texts(none)[1]).toBe('2 SESSIONS ARE WAITING ON YOU');
  });

  it('with nobody waiting there is no waiting line, and the totals come straight after when', () => {
    const lines = texts(reportOf([file(p(1), NOON - 5)], [session('s', 'finished')]));
    expect(lines[0]).toMatch(/^SINCE /);
    expect(lines[1]).toBe('1 FILE CHANGED \u00b7 1 EDIT \u00b7 1 SESSION');
    expect(lines.join(' ')).not.toContain('WAITING');
  });

  it('a partial report is SAID: what was cut, with the true count beside the count shown; and what could not be read', () => {
    const cut = reportOf(many(4), [session('s', 'running')], { truncated: true, note: 'two transcripts could not be read' });
    cut.totals.files = 312;
    const lines = sinceWords(cut, OPTS);
    expect(lines.map((l) => l.text)).toEqual(expect.arrayContaining(['312 FILES CHANGED \u00b7 4 EDITS \u00b7 1 SESSION', 'LIST CUT: 312 FILES CHANGED, 4 SHOWN', 'PARTIAL: TWO TRANSCRIPTS COULD NOT BE READ']));
    expect(lines.filter((l) => l.tone === 'alert').map((l) => l.text)).toEqual(['LIST CUT: 312 FILES CHANGED, 4 SHOWN', 'PARTIAL: TWO TRANSCRIPTS COULD NOT BE READ']);
    // How many an agent wrote cannot be counted from a list that was cut: it is not said.
    expect(lines.map((l) => l.text).join(' ')).not.toContain('BY AGENTS');
    // Cut by the longest window there is.
    const long = reportOf(many(2), [], { truncated: true, from: NOON - SINCE_MAX_WINDOW_MS });
    expect(texts(long)).toContain('AWAY LONGER THAN 14 DAYS: CUT THERE');
    const sessionsCut = reportOf([], [session('s', 'running')], { truncated: true });
    sessionsCut.totals.sessions = 40;
    expect(texts(sessionsCut)).toEqual(expect.arrayContaining(['LIST CUT: 40 SESSIONS, 1 SHOWN', '1 RUNNING \u00b7 39 NOT LISTED']));
    expect(sinceLine(cut, 0)).toMatch(/PARTIAL$/);
  });

  it('a changed file with no place on the map is counted in words', () => {
    expect(texts(reportOf(many(3), []), { unplaced: 2 })).toContain('2 OF THEM HAVE NO PLACE ON THE MAP');
    expect(texts(reportOf(many(3), []), { unplaced: 1 })).toContain('1 OF THEM HAS NO PLACE ON THE MAP');
    expect(texts(reportOf(many(3), [])).join(' ')).not.toContain('NO PLACE');
  });

  it('with no earlier visit on record it says so, and that it covers the last day', () => {
    const first = reportOf(many(2), [], { first: true, from: NOON - SINCE_FIRST_WINDOW_MS });
    expect(texts(first)[0]).toBe('NO EARLIER VISIT ON RECORD \u00b7 THE LAST 1 D 0 H');
    expect(sinceLine(first, 0)).toMatch(/^NO EARLIER VISIT/);
  });

  it('no line is longer than the room it is given, at any width', () => {
    for (const cols of [24, 32, 47, 64, 120]) {
      for (const r of [full, EMPTY, reportOf(many(40), [waitingOne], { truncated: true, note: 'a very long note about a source that could not be read at all, which goes on and on' })]) {
        for (const line of sinceWords(r, { ...OPTS, cols, unplaced: 3 })) expect(line.text.length, `${cols}: ${line.text}`).toBeLessThanOrEqual(cols);
      }
    }
    expect(packParts(['A', 'B', 'C'], 5)).toEqual(['A \u00b7 B', 'C']);
    expect(packParts(['ABCDEFGHIJ'], 6)).toEqual(['ABCD..']);
  });

  it('NOTHING CHANGED is one line; a partial report still says it is partial', () => {
    expect(nothingChanged(EMPTY)).toBe(true);
    expect(sinceWords(EMPTY, OPTS)).toEqual([{ text: 'NOTHING CHANGED SINCE 21:58 YESTERDAY', tone: 'head' }]);
    expect(sinceLine(EMPTY, 0)).toBe('NOTHING CHANGED SINCE 21:58 YESTERDAY');
    const first = reportOf([], [], { first: true, from: NOON - SINCE_FIRST_WINDOW_MS });
    expect(texts(first)).toEqual(['NOTHING CHANGED IN THE LAST 1 D 0 H']);
    const blind = reportOf([], [], { note: 'the transcripts folder could not be read' });
    expect(sinceWords(blind, OPTS)).toEqual([{ text: 'NOTHING CHANGED SINCE 21:58 YESTERDAY', tone: 'head' }, { text: 'PARTIAL: THE TRANSCRIPTS FOLDER COULD NOT BE READ', tone: 'alert' }]);
    // A session that ran and wrote nothing is not "nothing".
    expect(nothingChanged(reportOf([], [session('s', 'finished')]))).toBe(false);
    expect(texts(reportOf([], [session('s', 'finished')]))[1]).toBe('NO FILE CHANGED \u00b7 1 SESSION');
  });
});

describe('the sequence: the first ten seconds', () => {
  const play = (files: SinceFile[], sessions: SinceSession[] = [], extra: Partial<SinceReport> = {}): SinceView => {
    const view = new SinceView();
    view.setReport(reportOf(files, sessions, extra), testMap().places, { cols: 64, tzOffsetMin: 0 });
    view.play(1000);
    return view;
  };

  it('until it is played the marks are simply there; played, it starts from nothing lit', () => {
    const view = new SinceView();
    view.setReport(reportOf(many(5), []), testMap().places, { cols: 64, tzOffsetMin: 0 });
    expect(view.phase).toBe('idle');
    expect(view.wordsShown).toBe(false);
    expect([0, 1, 2, 3, 4].map((i) => view.stage(i))).toEqual([3, 3, 3, 3, 3]);
    view.play(1000);
    view.advance(1000);
    expect(view.phase).toBe('playing');
    expect(view.wordsShown).toBe(true);
    expect(view.legendShown).toBe(false);
    expect(view.lit).toBe(0);
    expect([0, 1, 2, 3, 4].map((i) => view.stage(i))).toEqual([-1, -1, -1, -1, -1]);
  });

  it('the words are there from the first frame and for the whole ten seconds; then they go and the marks stay', () => {
    const view = play(many(12));
    for (const ms of [0, 16, 1999, 2000, 5000, 9999]) { view.advance(1000 + ms); expect(view.wordsShown, `${ms}`).toBe(true); }
    view.advance(1000 + SINCE_TIMING.totalMs);
    expect(view.phase).toBe('over');
    expect(view.wordsShown).toBe(false);
    expect(view.unseen).toBe(12);
    for (let i = 0; i < 12; i++) expect(view.stage(i)).toBe(3);
    expect(SINCE_TIMING.totalMs).toBe(10_000);
  });

  it('the places light IN THE ORDER IT HAPPENED: the oldest change first, whatever order the report lists them in', () => {
    const files = [file(p(10), NOON - 1000), file(p(30), NOON - 9000), file(p(20), NOON - 5000), file(p(40), NOON - 5000)];
    const view = play(files);
    expect(view.paths.slice(0, 4)).toEqual([p(30), p(20), p(40), p(10)]);
    expect(Array.from(view.slot.subarray(0, 4))).toEqual([30, 20, 40, 10]);
    for (let i = 1; i < 4; i++) expect(view.litAt[i]!).toBeGreaterThan(view.litAt[i - 1]!);
    const order: number[] = [];
    for (let ms = 0; ms <= 10_000; ms += FRAME) { view.advance(1000 + ms); for (let i = 0; i < 4; i++) if (view.stage(i) >= 0 && !order.includes(i)) order.push(i); }
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it('they begin at two seconds and have all lit by eight and a half, however many there are: one, forty-eight, two hundred and fifty-six', () => {
    for (const n of [1, 3, 48, 256]) {
      const view = play(many(n));
      expect(view.count).toBe(n);
      expect(view.litAt[0]).toBe(SINCE_TIMING.placesFromMs);
      expect(view.litAt[n - 1]!, `${n}`).toBeLessThanOrEqual(SINCE_TIMING.placesToMs);
      for (let i = 1; i < n; i++) {
        const gap = view.litAt[i]! - view.litAt[i - 1]!;
        expect(gap).toBeGreaterThanOrEqual(SINCE_TIMING.gapMinMs - 1e-9);
        expect(gap).toBeLessThanOrEqual(SINCE_TIMING.gapMaxMs + 1e-9);
      }
      view.advance(1000 + SINCE_TIMING.placesFromMs - 1);
      expect(view.lit).toBe(0);
      view.advance(1000 + SINCE_TIMING.placesToMs + SINCE_RING.length * SINCE_TIMING.ringStepMs + 1);
      expect(view.lit).toBe(n);
      for (let i = 0; i < n; i += Math.max(1, n >> 3)) expect(view.stage(i)).toBe(3);
    }
    expect(SINCE_TIMING.placesToMs).toBeLessThan(SINCE_TIMING.totalMs);
  });

  it('a place lights with a ring that grows through three sizes, a twelfth of a second each, and leaves its mark', () => {
    const view = play(many(1));
    const stageAt = (ms: number): number => { view.advance(1000 + SINCE_TIMING.placesFromMs + ms); return view.stage(0); };
    expect(stageAt(-1)).toBe(-1);
    expect([stageAt(0), stageAt(80), stageAt(84), stageAt(166), stageAt(167), stageAt(249), stageAt(251), stageAt(5000)]).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(SINCE_RING).toEqual([5, 9, 13]);
    // Reduced motion: no ring grows; a place is marked when its time comes.
    const calm = play(many(1));
    calm.setReducedMotion(true);
    calm.advance(1000 + SINCE_TIMING.placesFromMs - 1);
    expect(calm.stage(0)).toBe(-1);
    calm.advance(1000 + SINCE_TIMING.placesFromMs + 1);
    expect(calm.stage(0)).toBe(3);
  });

  it('the legend arrives with the first place, and names only the kinds of change the report holds', () => {
    const view = play([file(p(1), NOON - 5), file(p(2), NOON - 9, { who: ['you'], sessions: [], created: true })]);
    view.advance(1000 + 1999);
    expect(view.legendShown).toBe(false);
    view.advance(1000 + 2000);
    expect(view.legendShown).toBe(true);
    // `command` joined the legend on 2026-11-30 (a file changed on disk while an agent's command ran): this report holds none.
    expect(view.legend).toEqual({ agent: true, command: false, disk: true, created: true, missing: false });
    expect(play([file(p(1), NOON - 5, { missing: true })]).legend).toEqual({ agent: true, command: false, disk: false, created: false, missing: true });
  });

  it('SKIPPED AT ONCE by any input: the words are gone and every mark is simply there', () => {
    const view = play(many(20));
    view.advance(1000 + 900);
    expect(view.wordsShown).toBe(true);
    expect(view.stage(0)).toBe(-1);
    view.skip();
    // That very call: no frame has to pass.
    expect(view.phase).toBe('over');
    expect(view.wordsShown).toBe(false);
    expect(view.legendShown).toBe(false);
    for (let i = 0; i < 20; i++) expect(view.stage(i)).toBe(3);
    view.advance(1000 + 950);
    expect(view.phase).toBe('over');
    // Skipping what is not playing is nothing.
    view.skip();
    expect(view.phase).toBe('over');
  });

  it('REPLAYED on request: from the top, the same sequence', () => {
    const view = play(many(6));
    view.advance(1000 + 12_000);
    expect(view.phase).toBe('over');
    view.play(50_000);
    view.advance(50_000);
    expect(view.phase).toBe('playing');
    expect(view.t).toBe(0);
    expect(view.stage(0)).toBe(-1);
    view.advance(50_000 + SINCE_TIMING.placesFromMs + 10);
    expect(view.stage(0)).toBe(0);
    expect(sinceDeed(true)).toEqual({ deed: 'since', on: true });
    expect(sinceDeed(false)).toEqual({ deed: 'since', on: false });
    expect(DEED_RULES.since.class).toBe('view');
    expect(DEED_RULES.since.by).toEqual(['hand', 'mouse', 'key', 'voice']);
  });

  it('with NOTHING CHANGED it says so in one line and gets out of the way in two and a half seconds; twice that when the report is partial', () => {
    const view = new SinceView();
    view.setReport(EMPTY, testMap().places, { cols: 64, tzOffsetMin: 0 });
    expect(view.quiet).toBe(true);
    expect(view.lines).toHaveLength(1);
    expect(view.count).toBe(0);
    view.play(0);
    view.advance(2400);
    expect(view.wordsShown).toBe(true);
    expect(view.legendShown).toBe(false);
    view.advance(SINCE_TIMING.quietMs);
    expect(view.phase).toBe('over');
    expect(view.totalMs).toBe(2500);
    const blind = new SinceView();
    blind.setReport(reportOf([], [], { note: 'the transcripts folder could not be read' }), testMap().places, { cols: 64, tzOffsetMin: 0 });
    expect(blind.totalMs).toBe(5000);
    expect(blind.lines).toHaveLength(2);
  });

  it('it runs on the Workbench\'s clock: time that does not pass holds it, and a clock that went back does not replay it', () => {
    const view = play(many(4));
    view.advance(1000 + 3000);
    const lit = view.lit;
    for (let i = 0; i < 30; i++) view.advance(1000 + 3000);
    expect(view.lit).toBe(lit);
    expect(view.t).toBe(3000);
    view.advance(500);
    expect(view.t).toBe(0);
    expect(view.phase).toBe('playing');
  });

  it('with no report there is nothing to play', () => {
    const view = new SinceView();
    view.play(0);
    view.advance(100);
    expect(view.phase).toBe('idle');
    expect(view.wordsShown).toBe(false);
    view.setReport(reportOf(many(2), []), null, { cols: 64, tzOffsetMin: 0 });
    // And with no map, nothing has a place: all of it is counted, none of it drawn.
    expect([view.count, view.unplaced]).toEqual([0, 2]);
  });

  it('a frame of it allocates nothing', () => {
    const view = play(many(256));
    const clock = view.clock;
    clock[0] = 1000;
    let lit = 0;
    const moved = heapMoved(60_000, (i) => {
      clock[0] = clock[0]! + FRAME;
      if (view.phase !== 'playing') view.play(clock[0]!);
      view.run();
      // What the layer asks of it every frame.
      for (let k = 0; k < view.count; k++) if (view.stage(k) >= 0) lit++;
    });
    expect(lit).toBeGreaterThan(0);
    expect(moved).toBeLessThan(64 * 1024);
  });
});

describe('told apart, marked, counted: never hidden and never made up', () => {
  it('an agent\'s change and a change on disk no agent explains are different marks; created and missing are marked', () => {
    const view = new SinceView();
    view.setReport(reportOf([
      file(p(1), NOON - 4000), file(p(2), NOON - 3000, { who: ['you'], sessions: [] }), file(p(3), NOON - 2000, { who: ['agent', 'you'] }),
      file(p(4), NOON - 1000, { created: true }), file(p(5), NOON - 500, { who: ['you'], sessions: [], missing: true })
    ], []), testMap().places, { cols: 64, tzOffsetMin: 0 });
    expect(Array.from(view.kind.subarray(0, 5))).toEqual([SK.agent, SK.disk, SK.agent, SK.agent | SK.created, SK.disk | SK.missing]);
    // Where an agent wrote it, that is what is known of it: the doubt is kept for what no agent explains.
    expect(view.kind[2]! & SK.disk).toBe(0);
  });

  it('a changed file with no slot on the map is COUNTED and never placed; one with a slot is at that slot and nowhere else', () => {
    const { places } = testMap(64);
    const view = new SinceView();
    const files = [file(p(5), NOON - 1), file('c:/elsewhere/not-on-the-map.ts', NOON - 2), file(p(63), NOON - 3), file(p(64), NOON - 4)];
    view.setReport(reportOf(files, []), places, { cols: 64, tzOffsetMin: 0 });
    expect([view.count, view.unplaced]).toEqual([2, 2]);
    expect(view.count + view.unplaced).toBe(files.length);
    expect(Array.from(view.slot.subarray(0, 2)).sort((a, b) => a - b)).toEqual([5, 63]);
    expect(view.lines.map((l) => l.text)).toContain('2 OF THEM HAVE NO PLACE ON THE MAP');
    // The map arrives later with one of them on it: it is placed then.
    const bigger = testMap(128).places;
    view.setPlaces(bigger);
    expect([view.count, view.unplaced]).toEqual([3, 1]);
    expect(view.lines.map((l) => l.text)).toContain('1 OF THEM HAS NO PLACE ON THE MAP');
  });

  it('a mark stays until he has looked at its file, or says all are seen', () => {
    const view = new SinceView();
    view.setReport(reportOf(many(4), []), testMap().places, { cols: 64, tzOffsetMin: 0 });
    expect(view.unseen).toBe(4);
    expect(view.markSeen('C:\\Test\\Repo\\FILE-7.ts')).toBe(true);
    expect(view.markSeen(p(7))).toBe(false);
    expect(view.markSeen('c:/not/changed.ts')).toBe(false);
    expect(view.unseen).toBe(3);
    expect(view.stage(view.paths.indexOf(p(7)))).toBe(-1);
    // Played again, what he has looked at stays looked at.
    view.play(0);
    view.advance(9000);
    expect(view.stage(view.paths.indexOf(p(7)))).toBe(-1);
    view.seenAll();
    expect(view.unseen).toBe(0);
  });

  it('the same absence sent again keeps what he has looked at, unless that file has changed since; another absence starts afresh', () => {
    const { places } = testMap();
    const view = new SinceView();
    const first = reportOf(many(3), []);
    view.setReport(first, places, { cols: 64, tzOffsetMin: 0 });
    view.markSeen(p(0));
    view.markSeen(p(7));
    // Main sends it again: one of the two has been written again meanwhile.
    const again = reportOf([file(p(0), NOON - 60_000), file(p(7), NOON + 5000), file(p(14), NOON - 180_000)], []);
    view.setReport(again, places, { cols: 64, tzOffsetMin: 0 });
    expect([p(0), p(7), p(14)].map((path) => view.seen[view.paths.indexOf(path)])).toEqual([1, 0, 0]);
    // He leaves and comes back: a new report, from a later time.
    view.setReport(reportOf(many(3), [], { from: NOON - HOUR }), places, { cols: 64, tzOffsetMin: 0 });
    expect(view.unseen).toBe(3);
  });

  it('it is silent, by decision: nothing in it sounds or ticks', () => {
    for (const [kind, cue] of Object.entries(SINCE_CUES)) {
      expect(cue.sound, kind).toBeNull();
      expect(cue.wrist, kind).toBeNull();
      expect(cue.why.length).toBeGreaterThan(20);
    }
  });
});

/* ────────────────────────── the layer, against a GL that draws nothing ────────────────────────── */

function staged(report: SinceReport | null, opts: { width?: number; height?: number } = {}): { layer: SinceLayer; fake: ReturnType<typeof fakeGl>; frame: ReturnType<typeof insideFrame>; at: (ms: number) => void } {
  const fake = fakeGl();
  const layer = new SinceLayer(fake.gl);
  layer.setSnapshot(testMap().snapshot);
  layer.setReport(report, 0);
  const frame = insideFrame(opts.width ?? 960, opts.height ?? 540);
  // One frame so the layer knows the picture's size, then the entry from the top.
  layer.draw(frame, DRIVE, { time: 0 });
  layer.play({ time: 0 });
  return { layer, fake, frame, at: (ms) => { fake.reset(); layer.draw(frame, DRIVE, { time: ms }); } };
}

describe('the layer: what it writes', () => {
  const sessions = [session('aaaaaa111', 'waiting', { label: 'Builder' }), session('s2', 'running')];
  const files = [...many(20), file(p(900), NOON - 30 * 60_000, { who: ['you'], sessions: [] }), file(p(901), NOON - 31 * 60_000, { created: true }), file(p(902), NOON - 32 * 60_000, { missing: true }), file('c:/not/on/the/map.ts', NOON - 5)];
  const A = AGENT_ATLAS;
  const boxes = (fake: ReturnType<typeof fakeGl>): ReturnType<typeof fakeGl>['sprites'] => fake.sprites.filter((s) => s.u === A.boxX && s.v >= A.boxY && s.kind === ANCHOR.wallScaled);

  it('at 0 s: the words, all of them, and nothing on the wall', () => {
    const s = staged(reportOf(files, sessions));
    s.at(0);
    const words = wordsOf(s.fake.sprites);
    expect(words).toEqual(expect.arrayContaining(['SINCE 21:58 YESTERDAY \u00b7 AWAY 14 H 2 MIN', 'WAITING ON YOU: BUILDER', '24 FILES CHANGED \u00b7 24 EDITS \u00b7 2 SESSIONS', '1 OF THEM HAS NO PLACE ON THE MAP']));
    expect(s.fake.sprites.filter((q) => q.kind !== ANCHOR.screen)).toHaveLength(0);
    // The waiting line is second, straight under when.
    const rows = s.fake.sprites.filter((q) => q.u >= 0 && q.v < A.hallY).map((q) => q.y).filter((y, i, all) => all.indexOf(y) === i).sort((a, b) => b - a);
    const lineAt = (y: number): string => wordsOf(s.fake.sprites.filter((q) => q.y === y))[0]!;
    expect(lineAt(rows[0]!)).toMatch(/^SINCE /);
    expect(lineAt(rows[1]!)).toBe('WAITING ON YOU: BUILDER');
    expect(s.layer.stats()).toMatchObject({ phase: 'playing', places: 23, lit: 0, unplaced: 1 });
  });

  it('from 2 s the places light on the wall, each hung from the point of the sphere its file is at; the legend arrives, made of the same marks', () => {
    const s = staged(reportOf(files, sessions));
    s.at(SINCE_TIMING.placesFromMs + 20);
    const wall = s.fake.sprites.filter((q) => q.kind === ANCHOR.wallScaled);
    // The first ring: four sides of a square of five, round the oldest change (the missing one, 32 minutes ago).
    expect(wall).toHaveLength(4);
    const { places } = testMap();
    for (const q of wall) expect([q.ax, q.ay, q.az].map((v) => +v.toFixed(5))).toEqual([places.xyz[902 * 3]!, places.xyz[902 * 3 + 1]!, places.xyz[902 * 3 + 2]!].map((v) => +v.toFixed(5)));
    expect(Math.max(...wall.map((q) => q.w))).toBe(SINCE_RING[0]);
    expect(wordsOf(s.fake.sprites)).toEqual(expect.arrayContaining([expect.stringMatching(/BY AN AGENT\s+CHANGED ON DISK, NO AGENT ACTIVE\s+CREATED\s+MISSING/)]));
    // The legend's marks are the wall's own bitmaps, hung from the picture.
    expect(s.fake.sprites.filter((q) => q.kind === ANCHOR.screen && q.u === A.boxX)).toHaveLength(2);
    expect(s.fake.sprites.filter((q) => q.kind === ANCHOR.screen && q.v === A.markY && q.w === A.mark * q.scale)).toHaveLength(2);
  });

  it('at 5 s: what has lit stays lit (a square round its tile, the tile glowing), solid for an agent and dotted for a change no agent explains', () => {
    const s = staged(reportOf(files, sessions));
    s.at(5000);
    const lit = s.layer.stats().lit;
    expect(lit).toBeGreaterThan(5);
    expect(lit).toBeLessThan(23);
    const b = boxes(s.fake);
    // Every place that has finished lighting has its square; at most one is still a growing ring.
    expect(b.length).toBeGreaterThanOrEqual(lit - 1);
    expect(b.length).toBeLessThanOrEqual(lit);
    const { places } = testMap();
    const at = (slot: number): typeof b => b.filter((q) => Math.abs(q.ax - places.xyz[slot * 3]!) < 1e-5 && Math.abs(q.ay - places.xyz[slot * 3 + 1]!) < 1e-5 && Math.abs(q.az - places.xyz[slot * 3 + 2]!) < 1e-5);
    // The change on disk (slot 900): the dotted square. The created one (901): open at its corner, with a plus there. The missing one (902): a saltire.
    expect(at(900)[0]!.v).toBe(A.boxY + BOX.dotted * A.boxPitch);
    expect(at(901)[0]!.v).toBe(A.boxY + BOX.open * A.boxPitch);
    expect(at(902)[0]!.v).toBe(A.boxY + BOX.open * A.boxPitch);
    const marks = s.fake.sprites.filter((q) => q.kind === ANCHOR.wallScaled && q.v === A.markY && q.w === A.mark);
    expect(marks.map((q) => q.u).sort((x, y) => x - y)).toEqual([A.markX, A.markX + A.markPitch]);
    // The square is just outside a tile of eleven, centred on it; the mark is centred on its upper right corner.
    for (const q of b) expect([q.x, q.y, q.w, q.h]).toEqual([-6, -6, 13, 13]);
    for (const q of marks) expect([q.x, q.y]).toEqual([4, 4]);
    // The glow inside each square, while the words are up.
    expect(s.fake.sprites.filter((q) => q.kind === ANCHOR.wallScaled && q.u < 0 && q.w === 11 && q.h === 11).length).toBe(b.length);
  });

  it('at 10 s the words have gone and every changed place on the map keeps its mark, without the glow', () => {
    const s = staged(reportOf(files, sessions));
    s.at(SINCE_TIMING.totalMs + 20);
    expect(wordsOf(s.fake.sprites)).toEqual([]);
    expect(s.fake.sprites.filter((q) => q.kind === ANCHOR.screen)).toHaveLength(0);
    expect(boxes(s.fake)).toHaveLength(23);
    expect(s.fake.sprites.filter((q) => q.u < 0)).toHaveLength(0);
    expect(s.layer.stats()).toMatchObject({ phase: 'over', unseen: 23 });
    // He looks at one: its mark goes. He says all are seen: nothing is drawn at all.
    expect(s.layer.seen(p(0))).toBe(true);
    s.at(SINCE_TIMING.totalMs + 40);
    expect(boxes(s.fake)).toHaveLength(22);
    s.layer.seenAll();
    s.at(SINCE_TIMING.totalMs + 60);
    expect(s.fake.sprites).toHaveLength(0);
  });

  it('skipped: the very next frame has no words; replayed: they are back', () => {
    const s = staged(reportOf(files, sessions));
    s.at(900);
    expect(s.layer.playing).toBe(true);
    expect(wordsOf(s.fake.sprites).length).toBeGreaterThan(3);
    s.layer.skip();
    expect(s.layer.playing).toBe(false);
    s.at(917);
    expect(wordsOf(s.fake.sprites)).toEqual([]);
    expect(boxes(s.fake)).toHaveLength(23);
    s.layer.play({ time: 2000 });
    s.at(2000);
    expect(wordsOf(s.fake.sprites).length).toBeGreaterThan(3);
    expect(boxes(s.fake)).toHaveLength(0);
  });

  it('nothing changed: one line on the plate, nothing on the wall, and gone after two and a half seconds', () => {
    const s = staged(EMPTY);
    s.at(600);
    expect(wordsOf(s.fake.sprites)).toEqual(['NOTHING CHANGED SINCE 21:58 YESTERDAY']);
    expect(s.fake.sprites.filter((q) => q.kind !== ANCHOR.screen)).toHaveLength(0);
    s.at(SINCE_TIMING.quietMs + 20);
    expect(s.fake.sprites).toHaveLength(0);
    expect(s.fake.calls.get('drawArraysInstanced') ?? 0).toBe(0);
  });

  it('a partial report: what was cut and what could not be read are on the plate, each marked with a bar', () => {
    const cut = reportOf(many(8), sessions, { truncated: true, note: 'two transcripts could not be read' });
    cut.totals.files = 312;
    const s = staged(cut);
    s.at(100);
    const words = wordsOf(s.fake.sprites);
    expect(words).toEqual(expect.arrayContaining(['LIST CUT: 312 FILES CHANGED, 8 SHOWN', 'PARTIAL: TWO TRANSCRIPTS COULD NOT BE READ']));
    // Three lines he should not miss (the waiting one and these two): three bars at the plate's left.
    expect(s.fake.sprites.filter((q) => q.kind === ANCHOR.screen && q.u < 0 && q.w === 3 && q.x === 4)).toHaveLength(3);
  });

  it('in a narrow picture the words are set narrower and the legend falls into rows: nothing runs off the picture', () => {
    for (const [width, height] of [[360, 640], [960, 540], [480, 270]] as const) {
      const s = staged(reportOf(files, sessions), { width, height });
      s.at(5000);
      const screen = s.fake.sprites.filter((q) => q.kind === ANCHOR.screen);
      expect(screen.length).toBeGreaterThan(50);
      for (const q of screen) {
        expect(q.ax + q.x, `${width}`).toBeGreaterThanOrEqual(0);
        expect(q.ax + q.x + q.w, `${width}: ${JSON.stringify(q)}`).toBeLessThanOrEqual(width);
        expect(q.ay + q.y).toBeGreaterThanOrEqual(0);
        expect(q.ay + q.y + q.h).toBeLessThanOrEqual(height);
      }
      // All four of the legend's marks are there.
      expect(screen.filter((q) => q.u === A.boxX).length + screen.filter((q) => q.v === A.markY && q.w === A.mark * q.scale).length).toBe(4);
    }
  });

  it('every number it writes is a whole number of pixels, and it leaves the blend as it found it', () => {
    const s = staged(reportOf(files, sessions));
    for (const ms of [0, 2100, 5000, 9000, 11_000]) {
      s.at(ms);
      for (const q of s.fake.sprites) for (const v of [q.x, q.y, q.w, q.h, q.ox, q.oy, q.scale]) expect(Number.isInteger(v), JSON.stringify(q)).toBe(true);
      if (s.fake.blends.length) expect(s.fake.blends[s.fake.blends.length - 1]).toEqual([21, 21]);
    }
  });

  it('outside the globe, or with no report, it draws nothing', () => {
    const s = staged(reportOf(files, sessions));
    s.fake.reset();
    s.layer.draw(insideFrame(960, 540, 0.4), DRIVE, { time: 3000 });
    expect(s.fake.calls.size).toBe(0);
    const none = staged(null);
    none.at(100);
    expect(none.fake.calls.size).toBe(0);
    s.layer.enabled = false;
    s.at(3000);
    expect(s.fake.calls.size).toBe(0);
  });

  it('a full report (256 changed places) fits in what it may write, and a frame of it allocates nothing', () => {
    const fake = fakeGl(false);
    const layer = new SinceLayer(fake.gl);
    layer.setSnapshot(testMap().snapshot);
    const all = Array.from({ length: 256 }, (_, i) => file(p(i * 16), NOON - (i + 1) * 1000, i % 5 === 0 ? { who: ['you'], sessions: [] } : i % 7 === 0 ? { created: true } : i % 11 === 0 ? { missing: true } : {}));
    layer.setReport(reportOf(all, sessions, { truncated: true, note: 'two transcripts could not be read' }), 0);
    const frame = insideFrame();
    const sim = { time: 0 };
    layer.draw(frame, DRIVE, sim);
    layer.play(sim);
    let most = 0;
    const moved = heapMoved(12_000, () => {
      sim.time += 1000 / 60;
      // Played again each time it ends, so every part of the entry is in the measure.
      if (!layer.playing) layer.play(sim);
      layer.draw(frame, DRIVE, sim);
      const n = layer.stats().sprites;
      if (n > most) most = n;
    });
    expect(most).toBeGreaterThan(256);
    expect(most).toBeLessThan(4096);
    expect(layer.stats().dropped).toBe(0);
    // `stats()` makes one small object a call here (the test's own asking); one boxed number a frame more would be 192 KB a batch.
    expect(moved).toBeLessThan(1024 * 1024);
  });

  it('it answers no input and performs nothing: what starts it and what skips it are called from outside', () => {
    for (const fileName of ['src/renderer/hologram/since-layer.ts', 'packages/shared/workbench-since-view.ts']) {
      const code = readFileSync(fileName, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const banned of ['addEventListener', 'onclick', 'keydown', 'ipcRenderer', 'window.skynet', 'localStorage', 'setTimeout', 'setInterval', 'requestAnimationFrame']) expect(code, `${fileName}: ${banned}`).not.toContain(banned);
      expect(code).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket/);
    }
    // The shared half names no clock at all; the layer names one only to say which time zone it is in.
    expect(readFileSync('packages/shared/workbench-since-view.ts', 'utf8')).not.toMatch(/Date\.now|performance\.now|new Date/);
    expect(readFileSync('src/renderer/hologram/since-layer.ts', 'utf8').match(/new Date\(\)/g)).toHaveLength(1);
  });
});
