import { describe, expect, it } from 'vitest';
import {
  CHOICE_ACT,
  PENDING_CHOICE_MS,
  PHRASE_ACT,
  PHRASE_ASK,
  answerChoice,
  askLine,
  charSimilarity,
  choiceOpen,
  decide,
  editDistance,
  foldText,
  forgetLastIn,
  isForgetThat,
  learnIn,
  matchPhrase,
  normalisePhrase,
  pageOrNode,
  parsePhrasebook,
  phraseEntry,
  phraseSimilarity,
  serialisePhrase,
  tokenJaccard,
  type Choice,
  type PhraseEntry
} from '../packages/shared/phrasebook.js';

/** Ask when unsure, then remember; the phrasebook's tiers 1 and 2 (docs/11 § Desktop control; docs/12 Part C). */

const AT = new Date('2026-11-11T21:30:00Z');
const entry = (s: string, k: PhraseEntry['k'], id: string): PhraseEntry => phraseEntry(s, k, id, AT)!;

const BOOKMARK: Choice = { kind: 'url', id: 'https://dashboard.twitch.tv/u/x/stream-manager', label: 'the Stream Manager bookmark', score: 100, words: ['STREAM MANAGER', '【 vids & streams 】', 'bookmark'] };
const NODE: Choice = { kind: 'node', id: 'root/n_bot', label: 'the Streamerbot node', score: 98, words: ['STREAMERBOT', 'node', 'board'], name: 'STREAMERBOT' };
const CAL_WORK: Choice = { kind: 'url', id: 'https://cal/work', label: 'the Calendar bookmark in WORK', score: 100, words: ['CALENDAR', '💻 【 ＷＯＲＫ】', 'bookmark'] };
const CAL_FF: Choice = { kind: 'url', id: 'https://cal/ff', label: 'the Calendar bookmark in Mozilla Firefox', score: 100, words: ['Calendar', 'Mozilla Firefox', 'bookmark'] };

describe('folding and normalising', () => {
  it('reads styled letters as plain ones: fullwidth, mathematical, small capitals, & as and', () => {
    expect(foldText('💻 【﻿ ＷＯＲＫ】')).toBe('work');
    expect(foldText('[📝] 𝑻𝑨𝑿𝑬𝑺 & 𝑫𝑶𝑪𝑼𝑴𝑬𝑵𝑻𝑺')).toBe('taxes and documents');
    expect(foldText('ᴘᴀꜱᴛ ᴡᴏʀᴋ')).toBe('past work');
    expect(foldText("Don't")).toBe('dont');
  });

  it('drops the wake word, the courtesy, articles and "my", and nothing else', () => {
    expect(normalisePhrase('Jarvis, could you open my Stream Manager in Firefox, please?')).toBe('open stream manager in firefox');
    expect(normalisePhrase('open the stream manager in firefox')).toBe('open stream manager in firefox');
    expect(normalisePhrase('um, open uh the thing')).toBe('open thing');
    expect(normalisePhrase('Jarvis')).toBe('');
  });
});

describe('similarity', () => {
  it('counts insertions, deletions, substitutions and swaps', () => {
    expect(editDistance('manager', 'manger')).toBe(1);
    expect(editDistance('ab', 'ba')).toBe(1);
    expect(editDistance('', 'abc')).toBe(3);
    expect(charSimilarity('same', 'same')).toBe(1);
  });

  it('treats a near-miss word as the word, and short words exactly', () => {
    expect(tokenJaccard(['stream', 'manger'], ['stream', 'manager'])).toBe(1);
    expect(tokenJaccard(['on', 'two'], ['on', 'too'])).toBeLessThan(1);
    expect(phraseSimilarity('open stream manger', 'open stream manager')).toBeGreaterThan(PHRASE_ACT);
    expect(phraseSimilarity('type hello in notepad', 'type goodbye in notepad')).toBeLessThan(PHRASE_ACT);
  });
});

describe('the phrasebook list', () => {
  const book = [
    entry('open stream manager', 'node', 'root/n_bot'),
    entry('fire up twitch dashboard', 'url', 'https://dashboard.twitch.tv/u/x/stream-manager'),
    entry('open notepad and type hello', 'plan', 'open notepad and type hello')
  ];

  it('finds an exact normalised sentence first', () => {
    const hit = matchPhrase('Jarvis, open the Stream Manager please', book);
    expect(hit).toMatchObject({ exact: true, score: 1, entry: { k: 'node', id: 'root/n_bot' } });
  });

  it('then a similar one, at a score the caller acts on or asks about', () => {
    const misheard = matchPhrase('fire up twitch dashbord', book);
    expect(misheard?.exact).toBe(false);
    expect(misheard?.entry.k).toBe('url');
    expect(misheard!.score).toBeGreaterThanOrEqual(PHRASE_ACT);
    const loose = matchPhrase('fire up the twitch board', book);
    if (loose) expect(loose.score).toBeLessThan(PHRASE_ACT);
  });

  it('never fuzzily matches one word, or a sentence about something else', () => {
    expect(matchPhrase('yes', [entry('yes sir indeed', 'url', 'https://a/')])).toBeNull();
    expect(matchPhrase('what time is it', book)).toBeNull();
    expect(matchPhrase('how are you doing today', book)).toBeNull();
  });

  it('gives a near tie between two meanings to nobody', () => {
    const twins = [entry('open work calendar', 'url', 'https://cal/work'), entry('open home calendar', 'url', 'https://cal/home')];
    expect(matchPhrase('open dork calendar', twins)?.entry.id ?? null).not.toBe('https://cal/home');
    const tie = matchPhrase('open zork calendar', [entry('open work calendar', 'url', 'https://a/'), entry('open fork calendar', 'url', 'https://b/')]);
    expect(tie).toBeNull();
  });

  it('keeps one pair per sentence, the newest last, at most the cap', () => {
    let list: PhraseEntry[] = [];
    for (let i = 0; i < 12; i++) list = learnIn(list, entry(`open page number ${i}`, 'url', `https://p/${i}`), 10);
    expect(list).toHaveLength(10);
    expect(list[0]!.s).toBe('open page number 2');
    list = learnIn(list, entry('open page number 5', 'url', 'https://p/new'), 10);
    expect(list).toHaveLength(10);
    expect(list[list.length - 1]).toMatchObject({ s: 'open page number 5', id: 'https://p/new' });
  });

  it('forgets the last pair learned', () => {
    const { entries, forgotten } = forgetLastIn(book);
    expect(forgotten?.k).toBe('plan');
    expect(entries).toHaveLength(2);
    expect(forgetLastIn([]).forgotten).toBeNull();
  });

  it('writes only the sentence, the kind, the id and the day', () => {
    const e = phraseEntry('Jarvis, open my Stream Manager!', 'url', 'https://x/', AT)!;
    expect(e).toEqual({ s: 'open stream manager', k: 'url', id: 'https://x/', d: '2026-11-11' });
    const line = serialisePhrase({ ...e, audio: 'nope', at: AT.toISOString() } as PhraseEntry);
    expect(JSON.parse(line)).toEqual({ s: 'open stream manager', k: 'url', id: 'https://x/', d: '2026-11-11' });
    expect(line).not.toMatch(/T21:30/);
    expect(phraseEntry('', 'url', 'https://x/', AT)).toBeNull();
    expect(phraseEntry('open x', 'url', '', AT)).toBeNull();
  });

  it('reads the file back, skipping torn and foreign lines, last pair per sentence wins', () => {
    const text = [
      serialisePhrase(entry('open a page', 'url', 'https://a/')),
      '{"s":"broken',
      'not json',
      JSON.stringify({ s: 'open b', k: 'shell', id: 'rm -rf', d: '2026-11-11' }),
      JSON.stringify({ s: 'open c', k: 'url', id: 'https://c/', d: 'yesterday' }),
      serialisePhrase(entry('open a page', 'url', 'https://a2/')),
      ''
    ].join('\n');
    expect(parsePhrasebook(text)).toEqual([{ s: 'open page', k: 'url', id: 'https://a2/', d: '2026-11-11' }]);
  });

  it('hears "forget that" and its variants, and nothing else', () => {
    for (const s of ['forget that', 'Jarvis, forget that.', 'unlearn that', "don't remember that", 'forget what you just learned']) expect(isForgetThat(s), s).toBe(true);
    for (const s of ['forget the action', 'forget it all happened yesterday', 'remember that', 'forget about the meeting']) expect(isForgetThat(s), s).toBe(false);
  });
});

describe('the ask', () => {
  it('acts on a clear best, asks a tie or a loose match, and gives a named site its tie', () => {
    expect(decide([BOOKMARK])).toEqual({ act: BOOKMARK });
    expect(decide([{ ...BOOKMARK, score: 70 }])).toEqual({ ask: [{ ...BOOKMARK, score: 70 }] });
    expect(decide([BOOKMARK, NODE])).toEqual({ ask: [BOOKMARK, NODE] });
    expect(decide([BOOKMARK, { ...NODE, score: 60 }])).toEqual({ act: BOOKMARK });
    const site: Choice = { kind: 'url', id: 'https://www.youtube.com/', label: 'YouTube', score: 100, words: ['YouTube'], site: true };
    expect(decide([{ ...BOOKMARK, score: 100 }, site])).toEqual({ act: site });
    expect(decide([{ ...BOOKMARK, score: 30 }])).toBeNull();
    const four = [BOOKMARK, NODE, CAL_WORK, CAL_FF];
    const asked = decide(four);
    expect(asked && 'ask' in asked ? asked.ask : []).toHaveLength(3);
    expect(CHOICE_ACT).toBe(80);
  });

  it('weighs a page against a node: a fragment loses, the same words are asked about, a loose page never wins', () => {
    expect(pageOrNode(100, 0)).toBe('page');
    expect(pageOrNode(100, 48)).toBe('page');
    expect(pageOrNode(100, 84)).toBe('ask');
    expect(pageOrNode(100, 100)).toBe('ask');
    expect(pageOrNode(92, 100)).toBe('node');
    expect(pageOrNode(75, 40)).toBe('node');
  });

  it('asks in one short line with at most three options', () => {
    expect(askLine([BOOKMARK])).toBe('Did you mean the Stream Manager bookmark?');
    expect(askLine([BOOKMARK, NODE])).toBe('Which one: the Stream Manager bookmark, or the Streamerbot node?');
    expect(askLine([BOOKMARK, NODE, CAL_WORK, CAL_FF])).toBe('Which one: the Stream Manager bookmark, the Streamerbot node, or the Calendar bookmark in WORK?');
  });

  it('takes the answer by kind, by name, by position, by folder, or yes and no', () => {
    const two = [BOOKMARK, NODE];
    expect(answerChoice('the bookmark', two)).toEqual({ pick: 0 });
    expect(answerChoice('the node', two)).toEqual({ pick: 1 });
    expect(answerChoice('Streamerbot', two)).toEqual({ pick: 1 });
    expect(answerChoice('the stream manager one', two)).toEqual({ pick: 0 });
    expect(answerChoice('the second one', two)).toEqual({ pick: 1 });
    expect(answerChoice('number one', two)).toEqual({ pick: 0 });
    expect(answerChoice('the latter', two)).toEqual({ pick: 1 });
    expect(answerChoice('neither', two)).toEqual({ cancel: true });
    expect(answerChoice('yes', two)).toEqual({ again: true });
    expect(answerChoice('yes', [BOOKMARK])).toEqual({ pick: 0 });
    expect(answerChoice('no', [BOOKMARK])).toEqual({ cancel: true });
    expect(answerChoice('the one in work', [CAL_WORK, CAL_FF])).toEqual({ pick: 0 });
    expect(answerChoice('firefox', [CAL_WORK, CAL_FF])).toEqual({ pick: 1 });
    expect(answerChoice('third', two)).toEqual({ again: true });
  });

  it('does not take a new request for an answer', () => {
    expect(answerChoice('what time is it', [BOOKMARK, NODE])).toBeNull();
    expect(answerChoice('open youtube on two', [BOOKMARK, NODE])).toBeNull();
    expect(answerChoice('move the stream deck left two', [BOOKMARK, NODE])).toBeNull();
  });

  it('holds the question for the very next turn only, and not past 45 s', () => {
    const pending = { turnId: 7, sentence: 'open stream manager', choices: [BOOKMARK, NODE], at: 1000 };
    expect(choiceOpen(pending, 8, 2000)).toBe(true);
    expect(choiceOpen(pending, 9, 2000)).toBe(false);
    expect(choiceOpen(pending, 7, 2000)).toBe(false);
    expect(choiceOpen(pending, 8, 1000 + PENDING_CHOICE_MS + 1)).toBe(false);
    expect(choiceOpen(null, 8, 2000)).toBe(false);
    expect(PHRASE_ASK).toBeLessThan(PHRASE_ACT);
  });
});
