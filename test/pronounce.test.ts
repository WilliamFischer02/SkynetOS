import { describe, expect, it } from 'vitest';
import {
  BUILTIN_LEXICON,
  LEXICON_LIMITS,
  cardinal,
  compileLexicon,
  mapWordMarks,
  ordinal,
  originalOffset,
  pairWords,
  parseLexicon,
  parseLexiconText,
  pronounce,
  yearWords
} from '../packages/shared/pronounce.js';

/** What F5 is sent for a line, with the built-in lexicon only. */
const say = (text: string, user?: Record<string, unknown>): string =>
  pronounce(text, user ? { lexicon: compileLexicon(parseLexicon(user).entries) } : {}).text;

describe('number words', () => {
  it('reads cardinals the British way, with "and" after the hundreds', () => {
    expect(cardinal(0)).toBe('zero');
    expect(cardinal(7)).toBe('seven');
    expect(cardinal(13)).toBe('thirteen');
    expect(cardinal(42)).toBe('forty two');
    expect(cardinal(100)).toBe('one hundred');
    expect(cardinal(105)).toBe('one hundred and five');
    expect(cardinal(312)).toBe('three hundred and twelve');
    expect(cardinal(1500)).toBe('one thousand five hundred');
    expect(cardinal(2026)).toBe('two thousand and twenty six');
    expect(cardinal(1_000_000)).toBe('one million');
    expect(cardinal(1_000_005)).toBe('one million and five');
    expect(cardinal(1_234_567)).toBe('one million two hundred and thirty four thousand five hundred and sixty seven');
    expect(cardinal(-5)).toBe('minus five');
  });

  it('reads ordinals', () => {
    expect(ordinal(1)).toBe('first');
    expect(ordinal(2)).toBe('second');
    expect(ordinal(3)).toBe('third');
    expect(ordinal(5)).toBe('fifth');
    expect(ordinal(12)).toBe('twelfth');
    expect(ordinal(20)).toBe('twentieth');
    expect(ordinal(23)).toBe('twenty third');
    expect(ordinal(100)).toBe('one hundredth');
    expect(ordinal(101)).toBe('one hundred and first');
  });

  it('reads years and model numbers in pairs', () => {
    expect(yearWords(2026)).toBe('twenty twenty six');
    expect(yearWords(2000)).toBe('two thousand');
    expect(yearWords(2007)).toBe('two thousand and seven');
    expect(yearWords(2010)).toBe('twenty ten');
    expect(yearWords(1999)).toBe('nineteen ninety nine');
    expect(yearWords(1900)).toBe('nineteen hundred');
    expect(yearWords(1905)).toBe('nineteen oh five');
    expect(pairWords(5070)).toBe('fifty seventy');
    expect(pairWords(1080)).toBe('ten eighty');
    expect(pairWords(4090)).toBe('forty ninety');
  });
});

describe('pronounce: numbers in a line', () => {
  it('leaves a plain sentence exactly as it was, with no spans', () => {
    const p = pronounce('Very well, sir. The board is green.');
    expect(p.text).toBe('Very well, sir. The board is green.');
    expect(p.spans).toEqual([]);
  });

  it('spells out decimals, thousands, years, percentages and negatives', () => {
    expect(say('The build finished in 4.2 seconds.')).toBe('The build finished in four point two seconds.');
    expect(say('1,500 files changed.')).toBe('one thousand five hundred files changed.');
    expect(say('It happened in 2026.')).toBe('It happened in twenty twenty six.');
    expect(say('Electron 44 is installed.')).toBe('Electron forty four is installed.');
    expect(say('50% done')).toBe('fifty percent done');
    expect(say('12.5 % left')).toBe('twelve point five percent left');
    expect(say('It is -5 outside.')).toBe('It is minus five outside.');
    expect(say('Agent 007 reporting.')).toBe('Agent zero zero seven reporting.');
    expect(say('0.5 of it')).toBe('zero point five of it');
  });

  it('reads money', () => {
    expect(say('$5.50')).toBe('five dollars fifty');
    expect(say('It cost $1.')).toBe('It cost one dollar.');
    expect(say('$0.99')).toBe('ninety nine cents');
    expect(say('$1.2M raised')).toBe('one point two million dollars raised');
    expect(say('£20 each')).toBe('twenty pounds each');
    expect(say('€3')).toBe('three euros');
  });

  it('reads units, singular and plural, and ranges with a unit', () => {
    expect(say('250 ms')).toBe('two hundred and fifty milliseconds');
    expect(say('1 s')).toBe('one second');
    expect(say('3.5 GB free')).toBe('three point five gigabytes free');
    expect(say('12GB of VRAM')).toBe('twelve gigabytes of V ram');
    expect(say('1 GB')).toBe('one gigabyte');
    expect(say('5-10 ms')).toBe('five to ten milliseconds');
    expect(say('60 fps')).toBe('sixty frames per second');
    expect(say('5k files')).toBe('five thousand files');
    expect(say('2x faster')).toBe('two times faster');
    expect(say('about 30 min')).toBe('about thirty minutes');
  });

  it('reads times, dates and ordinals', () => {
    expect(say('at 6:30')).toBe('at six thirty');
    expect(say('at 6:05')).toBe('at six oh five');
    expect(say('at 6:00')).toBe("at six o'clock");
    expect(say('at 14:30')).toBe('at fourteen thirty');
    expect(say('at 6:30 pm')).toBe('at six thirty p.m.');
    expect(say('at 9am')).toBe('at nine a.m.');
    expect(say('2026-12-05')).toBe('the fifth of December twenty twenty six');
    expect(say('due December 5, 2026')).toBe('due December fifth, twenty twenty six');
    expect(say('due Dec 5')).toBe('due December fifth');
    expect(say('on 5 December')).toBe('on the fifth of December');
    expect(say('the 23rd run')).toBe('the twenty third run');
  });

  it('reads versions as versions, IP addresses digit by digit', () => {
    expect(say('v1.2.3 shipped')).toBe('version one point two point three shipped');
    expect(say('Python 3.10 is in the venv.')).toBe('Python three point ten is in the V env.');
    expect(say('Haiku 4.5 answered.')).toBe('Haiku four point five answered.');
    expect(say('on 127.0.0.1')).toBe('on one two seven dot zero dot zero dot one');
  });

  it('reads fractions, dimensions, ranges and model numbers', () => {
    expect(say('3/4 of it')).toBe('three quarters of it');
    expect(say('1/2 done')).toBe('one half done');
    expect(say('3/40 passed')).toBe('three out of forty passed');
    expect(say('1920x1080')).toBe('nineteen twenty by ten eighty');
    expect(say('pages 5-10')).toBe('pages five to ten');
    expect(say('the RTX 5070')).toBe('the R T X fifty seventy');
    expect(say('#5 and No. 6')).toBe('number five and number six');
  });
});

describe('pronounce: names, designators and initialisms', () => {
  it('says the app, its agents and its designators the way they are meant', () => {
    expect(say('SkynetOS is up.')).toBe('Skynet O S is up.');
    expect(say('Select U3.')).toBe('Select U three.');
    expect(say('D1 through D7')).toBe('D one through D seven');
    expect(say('JARVIS-PRIME and CC-SKYNET')).toBe('Jarvis Prime and C C Skynet');
    expect(say('PHANTOM DIRECTOR')).toBe('Phantom Director');
    expect(say('THE AUDITOR')).toBe('The Auditor');
    expect(say('F5-TTS')).toBe('F five T T S');
    expect(say('DeductionOS')).toBe('Deduction O S');
  });

  it('spells the initialisms that would otherwise read as words', () => {
    expect(say('The OS and the CI run passed; PR 12 is open.')).toBe('The O S and the C I run passed; P R twelve is open.');
    expect(say('Two PRs')).toBe("Two P R's");
    expect(say('the PSU and the LED')).toBe('the P S U and the L E D');
    expect(say('LED OK')).toBe('L E D okay');
    expect(say('npm run verify')).toBe('N P M run verify');
    expect(say('hmm')).toBe('hmm');
    expect(say('the JSON file')).toBe('the Jason file');
  });

  it('splits camel case and letters from digits', () => {
    expect(say('VoiceStudio')).toBe('Voice Studio');
    expect(say('TruthQuestRetro')).toBe('Truth Quest Retro');
    expect(say('Just1Nudge')).toBe('Just one Nudge');
    expect(say('MCCamOp')).toBe('M C Cam Op');
    expect(say('Tripo3D')).toBe('Tripo three D');
  });

  it('keeps an ordinary hyphenated word as it is', () => {
    expect(say('a well-known speech-server')).toBe('a well-known speech-server');
    expect(say('node_modules')).toBe('node modules');
  });
});

describe('William, 2026-12-05: "Phantom Suite" read too quickly and out of cadence', () => {
  it('says the repo, its director and its plugins as spaced words, AE as After Effects', () => {
    expect(say('AE-Phantom_Suite')).toBe('After Effects Phantom Suite');
    expect(say('AE-PHANTOM_SUITE')).toBe('After Effects Phantom Suite');
    expect(say('Phantom Suite')).toBe('Phantom Suite');
    expect(say('PHANTOM DIRECTOR is working on AE-Phantom_Suite, sir.')).toBe('Phantom Director is working on After Effects Phantom Suite, sir.');
    expect(say('AE GRAINR and AE FLAYR')).toBe('After Effects Grainer and After Effects Flayer');
    expect(say('C:/dev/AE-Phantom_Suite')).toBe('After Effects Phantom Suite');
  });
});

describe('pronounce: files, paths, links and symbols', () => {
  it('says a path by its file name and a file by its parts', () => {
    expect(say('C:/dev/SkynetOS/src/main/services/speech.ts')).toBe('speech dot T S');
    expect(say('in C:\\dev\\SkynetOS.')).toBe('in Skynet O S.');
    expect(say('docs/11-JARVIS-VOICE.md')).toBe('eleven Jarvis Voice dot M D');
    expect(say('board.schema.json')).toBe('board dot schema dot Jason');
    expect(say('whisper.cpp')).toBe('whisper dot C P P');
  });

  it('says a link by its host', () => {
    expect(say('see https://github.com/foo/bar.')).toBe('see github dot com.');
  });

  it('reads abbreviations and symbols', () => {
    expect(say('e.g. this one')).toBe('for example this one');
    expect(say('Firefox vs. Chrome')).toBe('Firefox versus Chrome');
    expect(say('A & B')).toBe('A and B');
    expect(say('a → b')).toBe('a to b');
    expect(say('~5 s')).toBe('about five seconds');
    expect(say('and/or')).toBe('and or');
  });
});

describe('the lexicon', () => {
  it('has the app’s own words', () => {
    expect(BUILTIN_LEXICON['SkynetOS']).toBe('Skynet O S');
    for (const [word, said] of Object.entries(BUILTIN_LEXICON)) {
      expect(word.trim()).toBe(word);
      expect(said).toMatch(/^[A-Za-z' .,-]+$/);
    }
  });

  it('reads both shapes of lexicon.json', () => {
    const wrapped = parseLexicon({ version: 1, words: { Loci: 'low sigh', nginx: { say: 'engine X' } } });
    expect(wrapped.errors).toEqual([]);
    expect(wrapped.entries.map((e) => [e.word, e.say])).toEqual([['Loci', 'low sigh'], ['nginx', 'engine X']]);
    const bare = parseLexicon({ Loci: 'low sigh' });
    expect(bare.entries.map((e) => e.word)).toEqual(['Loci']);
  });

  it('lets William override a built-in word, whole words only', () => {
    expect(say('SkynetOS is up.', { SkynetOS: 'Sky net oh ess' })).toBe('Sky net oh ess is up.');
    // "Skynet" is not a whole word inside "SkynetOS": the built-in entry still speaks.
    expect(say('SkynetOS', { Skynet: 'Sky net' })).toBe('Skynet O S');
    expect(say('Skynet', { Skynet: 'Sky net' })).toBe('Sky net');
    // Never inside an ordinary word…
    expect(say('items and sitting', { it: 'I T', sit: 'zit' })).toBe('items and sitting');
    // …but the pieces of a joined-up name are words of their own.
    expect(say('Open PaceKeeper.', { Keeper: 'Kee per' })).toBe('Open Pace Kee per.');
  });

  it('matches case as the key implies, unless told', () => {
    // A short all-capitals key is an initialism: case-sensitive.
    expect(say('IT desk and it', { IT: 'I T' })).toBe('I T desk and it');
    // Anything else matches in any case.
    expect(say('Loci and LOCI', { loci: 'low sigh' })).toBe('low sigh and low sigh');
    expect(say('Loci and loci', { Loci: { say: 'low sigh', case: 'sensitive' } })).toBe('low sigh and loci');
  });

  it('matches several words, and a key with punctuation', () => {
    expect(say('Claude Code is open.', { 'Claude Code': 'Clawed Code' })).toBe('Clawed Code is open.');
    expect(say('Written in C# today.', { 'C#': 'C sharp' })).toBe('Written in C sharp today.');
  });

  it('never throws on a bad file, and says what was wrong', () => {
    expect(parseLexiconText('not json').entries).toEqual([]);
    expect(parseLexiconText('not json').errors[0]).toMatch(/JSON/);
    expect(parseLexiconText('[1,2]').entries).toEqual([]);
    expect(parseLexiconText('null').entries).toEqual([]);
    expect(parseLexiconText('x'.repeat(LEXICON_LIMITS.maxBytes + 1)).errors[0]).toMatch(/LARGER/);
    const mixed = parseLexicon({ good: 'fine', '': 'empty key', bad: 'has <tags>', ctl: 'a\u0007b', long: 'x'.repeat(LEXICON_LIMITS.maxSay + 1), num: 5, nested: { say: 7 } });
    expect(mixed.entries.map((e) => e.word)).toEqual(['good']);
    expect(mixed.errors.length).toBe(6);
  });

  it('keeps at most the entry limit', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < LEXICON_LIMITS.maxEntries + 10; i++) many[`word${i}x`] = 'said';
    const parsed = parseLexicon(many);
    expect(parsed.entries.length).toBe(LEXICON_LIMITS.maxEntries);
    expect(parsed.errors.some((e) => /ENTRIES/.test(e))).toBe(true);
  });
});

describe('the caption still shows what was written', () => {
  it('maps a spoken position back to the written one', () => {
    const p = pronounce('Open U3 now.');
    expect(p.text).toBe('Open U three now.');
    expect(originalOffset(p, p.text.indexOf('three'))).toBe(5);
    expect(originalOffset(p, p.text.indexOf('U three'))).toBe(5);
    expect(originalOffset(p, p.text.indexOf('now'))).toBe('Open U3 now.'.indexOf('now'));
    expect(originalOffset(p, 0)).toBe(0);
  });

  it('turns word onsets in the spoken text into onsets in the written one', () => {
    const p = pronounce('Open U3 now.');
    const marks = [
      { at: 0, position: 0, length: 4 },
      { at: 300, position: 5, length: 1 },
      { at: 420, position: 7, length: 5 },
      { at: 700, position: 13, length: 4 }
    ];
    expect(mapWordMarks(p, marks)).toEqual([
      { at: 0, position: 0, length: 4 },
      { at: 300, position: 5, length: 2 },
      { at: 700, position: 8, length: 4 }
    ]);
  });
});
