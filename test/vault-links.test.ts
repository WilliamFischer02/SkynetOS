import { describe, expect, it } from 'vitest';
import {
  BLOCK_CALLOUT,
  BLOCK_END,
  BLOCK_START,
  LINK_DEFAULTS,
  applyEdits,
  capFor,
  findManagedBlock,
  isConflictCopyName,
  percentileRanks,
  phraseAllowed,
  planVaultLinks,
  rareTagLimit,
  renderBlock,
  summarisePlans,
  type LinkHistory,
  type LinkNoteInput,
  type LinkOptions,
  type NoteLinkPlan
} from '../packages/shared/vault-links.js';

/**
 * Linking a vault's notes to each other (William, 2026-12-05: "automatically create references /
 * interconnections in all my obsidian files so they visually connect to eachother"; asked how: "Add
 * the managed blocks and links"). The pure half: what is related to what, which plain mention of a
 * title becomes a link, the managed block at the end of a note, and that a second run over its own
 * output changes nothing. Every note here is invented.
 */

const note = (path: string, text: string | null, writable = true, why?: string): LinkNoteInput => ({ path, text, writable, ...(why ? { why } : {}) });

/** Plan, and the text each note would have after the run. */
function run(notes: LinkNoteInput[], options: Partial<LinkOptions> = {}, history?: LinkHistory): { plans: Map<string, NoteLinkPlan>; out: Map<string, string> } {
  const plans = planVaultLinks(notes, [], options, history);
  const out = new Map<string, string>();
  for (const n of notes) {
    const plan = plans.find((p) => p.path === n.path)!;
    out.set(n.path, n.text === null ? '' : applyEdits(n.text, plan.edits));
  }
  return { plans: new Map(plans.map((p) => [p.path, p])), out };
}

/** The same vault after the run: every note as the run left it. */
const after = (notes: LinkNoteInput[], out: Map<string, string>): LinkNoteInput[] => notes.map((n) => ({ ...n, text: n.text === null ? null : out.get(n.path)! }));

/** A note's text before its managed block. */
const bodyOf = (text: string): string => {
  const at = text.indexOf(BLOCK_START);
  return at < 0 ? text : text.slice(0, at);
};

describe('the managed block: its exact form', () => {
  it('is an Obsidian comment, a callout of topics, and a closing comment, one line each', () => {
    const block = renderBlock([
      { target: 'A.md', title: 'Alpha Note', link: '[[Alpha Note]]', why: 'mentioned here', score: 3 },
      { target: 'B/C.md', title: 'Bravo Charlie', link: '[[Bravo Charlie]]', why: 'shared tag `#garden`', score: 1.2 }
    ], '\n');
    expect(block.split('\n')).toEqual([
      '%% skynet:related start: written by SkynetOS, replaced on each run; edit outside it %%',
      '> [!related]+ Related topics',
      '> - [[Alpha Note]] · mentioned here',
      '> - [[Bravo Charlie]] · shared tag `#garden`',
      '%% skynet:related end %%'
    ]);
    expect(BLOCK_START.startsWith('%%') && BLOCK_START.endsWith('%%')).toBe(true);
    expect(BLOCK_END).toBe('%% skynet:related end %%');
    expect(BLOCK_CALLOUT).toBe('> [!related]+ Related topics');
    // No Dataview field by accident, and no raw template syntax.
    expect(block).not.toMatch(/::|<%|\{\{/);
  });

  it('is found only whole, outside code, with nothing but callout lines inside it', () => {
    const block = renderBlock([{ target: 'A.md', title: 'A thing', link: '[[A thing]]', why: 'mentioned here', score: 3 }], '\n');
    const text = `Body.\n\n${block}\n`;
    const found = findManagedBlock(text);
    expect(found).not.toBeNull();
    expect(found !== null && found !== 'damaged' && text.slice(found.start, found.end)).toBe(block);
    expect(findManagedBlock('No block here.')).toBeNull();
    // Quoted in a fenced code block (a note about SkynetOS, say): not a block.
    expect(findManagedBlock('```\n' + block + '\n```\n')).toBeNull();
    // Two blocks, a start with no end, or his own line typed inside it: damaged, so it is left alone.
    expect(findManagedBlock(`${block}\n\n${block}`)).toBe('damaged');
    expect(findManagedBlock(`${BLOCK_START}\n> - x\n`)).toBe('damaged');
    expect(findManagedBlock(`${BLOCK_START}\n> [!related]+ Related topics\nmy own line\n${BLOCK_END}`)).toBe('damaged');
  });
});

describe('inline links: the first plain mention of another note becomes a link', () => {
  const vault = (body: string): LinkNoteInput[] => [
    note('Machine Learning.md', 'About machine learning in general.\n'),
    note('Sourdough Starter.md', '---\naliases:\n  - levain\n---\nFlour and water.\n'),
    note('Reading.md', body)
  ];

  it('wraps the first mention, keeps the case it was written in, and links an alias to its note', () => {
    const { out, plans } = run(vault('I read about Machine Learning today. Machine Learning again.\nMy levain is alive.\n'));
    expect(bodyOf(out.get('Reading.md')!)).toBe('I read about [[Machine Learning]] today. Machine Learning again.\nMy [[Sourdough Starter|levain]] is alive.\n\n');
    const inline = plans.get('Reading.md')!.inline;
    expect(inline.map((l) => [l.title, l.written, l.link])).toEqual([
      ['Machine Learning', 'Machine Learning', '[[Machine Learning]]'],
      ['Sourdough Starter', 'levain', '[[Sourdough Starter|levain]]']
    ]);
    expect(inline[0]!.before).toBe('I read about');
    expect(inline[0]!.after).toBe('today. Machine Learning again.');
  });

  it('a different case is kept as the link\'s text', () => {
    const { out } = run(vault('notes on machine learning.\n'));
    expect(bodyOf(out.get('Reading.md')!)).toBe('notes on [[Machine Learning|machine learning]].\n\n');
  });

  it('never inside frontmatter, code, links, URLs, HTML, math, headings, callout titles, tables, comments, tags or field lines', () => {
    const lines = [
      '---',
      'topic: Machine Learning',
      '---',
      '# Machine Learning heading',
      'Machine Learning setext',
      '---',
      '> [!note] Machine Learning in a callout title',
      '```',
      'Machine Learning in a fence',
      '```',
      '    Machine Learning in indented code',
      'Inline `Machine Learning` code and $Machine Learning$ math.',
      'Some <b>Machine Learning</b> html.',
      'LINKED [Machine Learning](https://example.com/Machine Learning) and https://example.com/Machine_Learning.',
      '| Machine Learning | table |',
      '%% Machine Learning in a comment %%',
      'field:: Machine Learning',
      '#MachineLearning',
      ''
    ];
    const target = note('Machine Learning.md', 'x\n');
    const text = lines.join('\n');
    expect(run([target, note('Mixed.md', text)]).plans.get('Mixed.md')!.inline).toEqual([]);
    // A plain mention after all of that is the first one that may be linked, and it is.
    const { out } = run([target, note('Mixed.md', `${text}Plain Machine Learning here.\n`)]);
    expect(bodyOf(out.get('Mixed.md')!)).toBe(`${text}Plain [[Machine Learning]] here.\n\n`);
    // Already linked anywhere in the note: nothing is inserted.
    const linked = `${text.replace('LINKED', 'A [[Machine Learning]] link.')}Plain Machine Learning here.\n`;
    expect(run([target, note('Mixed.md', linked)]).plans.get('Mixed.md')!.inline).toEqual([]);
  });

  it('never next to a bracket', () => {
    const notes = [note('Garden Planning.md', 'x\n'), note('Other.md', 'See [Garden Planning] and ![Garden Planning.\n')];
    expect(run(notes).plans.get('Other.md')!.inline).toEqual([]);
  });

  it('guards: no common words, no short titles, no one-word title in another case, no ambiguous title, never itself', () => {
    const notes = [
      note('Notes.md', 'x\n'),          // a stopword
      note('Plan.md', 'x\n'),           // too short
      note('The Plan.md', 'x\n'),       // no word that is not a common one
      note('Python.md', 'x\n'),         // one word: its own case only
      note('A/Shared Name.md', 'x\n'),  // two notes of one name: ambiguous
      note('B/Shared Name.md', 'x\n'),
      note('Untitled 3.md', 'x\n'),
      note('2025-10-12.md', 'x\n'),     // no letters
      note('Self Portrait.md', 'Self Portrait mentions itself.\n'),
      note('Reader.md', 'notes, a plan, the plan, python, Python, Shared Name, untitled 3, 2025-10-12, Self Portrait.\n')
    ];
    const { plans } = run(notes);
    expect(plans.get('Reader.md')!.inline.map((l) => l.target)).toEqual(['Python.md', 'Self Portrait.md']);
    expect(plans.get('Reader.md')!.inline[0]!.written).toBe('Python');
    expect(plans.get('Self Portrait.md')!.inline).toEqual([]);
  });

  it('an alias two notes share is nobody\'s', () => {
    const notes = [
      note('First Topic.md', '---\naliases: [shared alias here]\n---\n'),
      note('Second Topic.md', '---\naliases: [shared alias here]\n---\n'),
      note('Reader.md', 'This is the shared alias here, again.\n')
    ];
    expect(run(notes).plans.get('Reader.md')!.inline).toEqual([]);
  });

  it('at most N inline links in a note, the most related first, and those already linked count', () => {
    const titles = ['Alpha Garden', 'Bravo Garden', 'Charlie Garden', 'Delta Garden', 'Echo Garden', 'Foxtrot Garden', 'Golf Garden'];
    const notes = titles.map((t) => note(`${t}.md`, 'x\n'));
    // Delta and Echo also mention the reader, so they are more related and come first.
    notes[3] = note('Delta Garden.md', 'See Reader Notebook.\n');
    notes[4] = note('Echo Garden.md', 'See Reader Notebook.\n');
    notes.push(note('Reader Notebook.md', `${titles.join(', ')}.\n`));
    const { plans } = run(notes, { maxInline: 3 });
    expect(plans.get('Reader Notebook.md')!.inline.map((l) => l.title)).toEqual(['Alpha Garden', 'Delta Garden', 'Echo Garden']);
    // With one of the three already linked by him, two are added.
    const linked = notes.slice(0, -1).concat(note('Reader Notebook.md', `[[Alpha Garden]] ${titles.slice(1).join(', ')}.\n`));
    expect(run(linked, { maxInline: 3 }).plans.get('Reader Notebook.md')!.inline.map((l) => l.title)).toEqual(['Delta Garden', 'Echo Garden']);
  });

  it('the phrase guard, directly', () => {
    expect(phraseAllowed('Machine Learning')).toBe(true);
    expect(phraseAllowed('Python')).toBe(true);
    expect(phraseAllowed('Notes')).toBe(false);
    expect(phraseAllowed('Plan')).toBe(false);
    expect(phraseAllowed('My Notes')).toBe(false);
    expect(phraseAllowed('Untitled 2')).toBe(false);
    expect(phraseAllowed('2026-01-01')).toBe(false);
    expect(phraseAllowed('Note #1')).toBe(false);
    expect(phraseAllowed('A [bracket] title')).toBe(false);
    expect(phraseAllowed('Pipe | title')).toBe(false);
  });
});

describe('the block: related topics at the end of each note', () => {
  it('lists the most related notes with why, the strongest first, and leaves out the weak', () => {
    const notes = [
      note('Hub Station.md', 'Links to [[Spoke Alpha]]. Mentions Spoke Bravo.\n'),
      note('Spoke Alpha.md', 'Back to Hub Station.\n'),
      note('Spoke Bravo.md', 'Nothing.\n'),
      note('Tagged Alpha.md', '---\ntags: [compost]\n---\nAlpha.\n'),
      note('Tagged Bravo.md', '---\ntags:\n  - compost\n---\nBravo.\n'),
      note('Lonely.md', 'Nothing at all.\n')
    ];
    const { plans } = run(notes);
    expect(plans.get('Hub Station.md')!.block.map((e) => [e.title, e.why])).toEqual([
      ['Spoke Alpha', 'mentioned both ways'],
      ['Spoke Bravo', 'mentioned here']
    ]);
    expect(plans.get('Spoke Bravo.md')!.block.map((e) => [e.title, e.why])).toEqual([['Hub Station', 'mentions this note']]);
    expect(plans.get('Tagged Alpha.md')!.block.map((e) => [e.title, e.why])).toEqual([['Tagged Bravo', 'shared tag `#compost`']]);
    // A note related to nothing gets no block at all.
    expect(plans.get('Lonely.md')!.blockAction).toBe('none');
    expect(plans.get('Lonely.md')!.edits).toEqual([]);
  });

  it('finds notes with similar words, and says so', () => {
    const words = 'sourdough hydration levain autolyse banneton crumb proofing scoring fermentation preferment';
    const notes = [
      note('Bread Diary.md', `${words} oven steam.\n`),
      note('Baking Log.md', `${words} flour salt.\n`),
      note('Car Repair.md', 'brake caliper rotor gasket torque wrench spark plug alternator battery.\n'),
      note('Bike Repair.md', 'chain derailleur spoke rim tyre pump saddle brake.\n')
    ];
    const { plans } = run(notes);
    expect(plans.get('Bread Diary.md')!.block.map((e) => [e.title, e.why])).toEqual([['Baking Log', 'similar words']]);
    expect(plans.get('Car Repair.md')!.block).toEqual([]);
  });

  it('keeps at most its cap of entries', () => {
    const notes = Array.from({ length: 12 }, (_, k) => note(`Topic Number ${String.fromCharCode(65 + k)}x.md`, 'See Central Station.\n'));
    notes.push(note('Central Station.md', 'Hub.\n'));
    expect(run(notes, { minBlock: 4, maxBlock: 4 }).plans.get('Central Station.md')!.block).toHaveLength(4);
  });

  it('is added at the very end after a blank line, keeping the note\'s trailing newline or its lack', () => {
    const base = [note('Garden Shed.md', 'Points at Ends With Newline and No Trailing Newline.\n')];
    const { out } = run([...base, note('Ends With Newline.md', 'Text.\n'), note('No Trailing Newline.md', 'Text.')]);
    const a = out.get('Ends With Newline.md')!;
    const b = out.get('No Trailing Newline.md')!;
    expect(a.startsWith(`Text.\n\n${BLOCK_START}`)).toBe(true);
    expect(a.endsWith(`${BLOCK_END}\n`)).toBe(true);
    expect(b.startsWith(`Text.\n\n${BLOCK_START}`)).toBe(true);
    expect(b.endsWith(BLOCK_END)).toBe(true);
  });

  it('a CRLF note gets a CRLF block; its BOM and frontmatter are untouched, byte for byte', () => {
    const fm = '﻿---\r\ntags: [x]\r\ncreated: 2026-01-01\r\n---\r\n';
    const text = `${fm}Body mentions Garden Shed here.\r\n`;
    const { out } = run([note('Garden Shed.md', 'Back to Windows Note.\n'), note('Windows Note.md', text)]);
    const result = out.get('Windows Note.md')!;
    expect(result.startsWith(fm)).toBe(true);
    expect(result.charCodeAt(0)).toBe(0xfeff);
    expect(result).toContain(`Body mentions [[Garden Shed]] here.\r\n\r\n${BLOCK_START}`);
    expect(result.replace(/\r\n/g, '')).not.toContain('\n');
    expect(result.endsWith(`${BLOCK_END}\r\n`)).toBe(true);
  });

  it('a later run replaces only its own block, in place, and keeps what he wrote around it', () => {
    const notes = [note('Garden Shed.md', 'x\n'), note('Potting Bench.md', 'Mentions Garden Shed.\n')];
    const first = run(notes).out.get('Potting Bench.md')!;
    const handEdited = `${first.replace('Mentions', 'He rewrote: mentions')}A line he added after the block.\n`;
    // Nothing changed elsewhere: nothing to do.
    const same = run([notes[0]!, note('Potting Bench.md', handEdited)]);
    expect(same.plans.get('Potting Bench.md')!.blockAction).toBe('same');
    expect(same.out.get('Potting Bench.md')).toBe(handEdited);
    // The shed now mentions the bench back: the entry's reason changes, in place, and only there.
    const changed = run([note('Garden Shed.md', 'Next to the Potting Bench.\n'), note('Potting Bench.md', handEdited)]);
    expect(changed.plans.get('Potting Bench.md')!.blockAction).toBe('replace');
    expect(changed.out.get('Potting Bench.md')).toBe(handEdited.replace('[[Garden Shed]] · mentioned here', '[[Garden Shed]] · mentioned both ways'));
  });

  it('a block he typed inside, or doubled, is left alone and said', () => {
    const notes = [note('Garden Shed.md', 'x\n'), note('Mine.md', `Mentions Garden Shed.\n\n${BLOCK_START}\n> [!related]+ Related topics\nmy own words\n${BLOCK_END}\n`)];
    const plan = run(notes).plans.get('Mine.md')!;
    expect(plan.skipped).toMatch(/related block/i);
    expect(plan.edits).toEqual([]);
  });
});

describe('idempotent, byte-faithful, and his edits are kept', () => {
  const vault = (): LinkNoteInput[] => [
    note('Machine Learning.md', '---\naliases: [ML models]\ntags: [ai]\n---\nGradient descent and Neural Networks.\n'),
    note('Neural Networks.md', '---\ntags:\n  - ai\n---\nLayers. See machine learning.\r\nMore lines.\r\n'),
    note('Garden Planning.md', '﻿Beds, compost and Sourdough Starter? No, compost.\n#garden\n'),
    note('Sourdough Starter.md', 'Flour, water, time.'),
    note('Weekly Review.md', '# Week\n- Read about ML models and neural networks.\n- Garden Planning for spring.\n\n> [!tip] Garden Planning\n> Plant Garden Planning early.\n'),
    note('Cloud Only.md', null, false, 'in the cloud')
  ];

  it('a second run over its own output changes nothing', () => {
    const notes = vault();
    const first = run(notes);
    const changed = [...first.plans.values()].filter((p) => p.edits.length > 0).map((p) => p.path);
    expect(changed.length).toBeGreaterThan(3);
    const second = run(after(notes, first.out));
    for (const plan of second.plans.values()) expect(plan.edits, plan.path).toEqual([]);
    const third = run(after(after(notes, first.out), second.out));
    for (const plan of third.plans.values()) expect(plan.edits, plan.path).toEqual([]);
  });

  it('every edit is a link around the words that were there, or the block added at the end; nothing else moves', () => {
    const notes = vault();
    const { plans } = run(notes);
    let inline = 0;
    let blocks = 0;
    for (const n of notes) {
      if (n.text === null) continue;
      for (const edit of plans.get(n.path)!.edits) {
        if (edit.end > edit.start) {
          const was = n.text.slice(edit.start, edit.end);
          expect(edit.text === `[[${was}]]` || edit.text.endsWith(`|${was}]]`), `${n.path}: ${edit.text} around "${was}"`).toBe(true);
          expect(was).not.toMatch(/[\r\n[\]|]/);
          inline++;
        } else {
          expect(edit.start).toBe(n.text.length);
          expect(edit.text).toMatch(/^(?:\r?\n){0,2}%% skynet:related start[^\n]*%%\r?\n> \[!related\]\+ Related topics(?:\r?\n> - \[\[[^\n]+)+\r?\n%% skynet:related end %%(?:\r?\n)?$/);
          blocks++;
        }
        // The frontmatter is never touched.
        const fmEnd = n.text.startsWith('---') ? n.text.indexOf('\n---', 3) + 4 : 0;
        expect(edit.start, n.path).toBeGreaterThanOrEqual(fmEnd);
      }
    }
    expect(inline).toBeGreaterThan(3);
    expect(blocks).toBeGreaterThan(3);
  });

  it('a link he took out is not put back, and a block he deleted is not added again', () => {
    const notes = vault();
    const first = run(notes);
    const history: LinkHistory = { links: new Map(), blocks: new Set() };
    for (const plan of first.plans.values()) {
      if (plan.inline.length) history.links.set(plan.path.toLowerCase(), new Set(plan.inline.map((l) => l.target.toLowerCase())));
      if (plan.blockAction === 'add' || plan.blockAction === 'replace') history.blocks.add(plan.path.toLowerCase());
    }
    const weekly = first.out.get('Weekly Review.md')!;
    expect(weekly).toContain('[[Garden Planning]]');
    // He unlinks it, and deletes the block of Garden Planning.
    const edited = new Map(first.out);
    edited.set('Weekly Review.md', weekly.replace('[[Garden Planning]]', 'Garden Planning'));
    edited.set('Garden Planning.md', bodyOf(first.out.get('Garden Planning.md')!).replace(/\n\n$/, '\n'));
    const second = run(after(notes, edited), {}, history);
    expect(second.plans.get('Weekly Review.md')!.inline).toEqual([]);
    expect(second.plans.get('Weekly Review.md')!.declined).toBe(1);
    expect(second.plans.get('Garden Planning.md')!.blockAction).toBe('none');
    expect(second.plans.get('Garden Planning.md')!.edits).toEqual([]);
  });

  it('notes it may not write are read for relatedness and get no edits', () => {
    const notes = vault().map((n) => (n.path === 'Garden Planning.md' ? { ...n, writable: false, why: 'edited in the last 10 minutes' } : n));
    const { plans } = run(notes);
    expect(plans.get('Garden Planning.md')!.skipped).toBe('edited in the last 10 minutes');
    expect(plans.get('Garden Planning.md')!.edits).toEqual([]);
    expect(plans.get('Weekly Review.md')!.inline.map((l) => l.title)).toContain('Garden Planning');
  });
});

describe('notes that belong to a plugin, templates and conflict copies', () => {
  it('are never written and never a topic', () => {
    const owned = ['Board.md', 'Drawing.excalidraw.md', 'Templates/Daily Template.md', 'Machine Learning - Copy.md'];
    const notes = [
      note('Board.md', '---\nkanban-plugin: basic\n---\n## Todo\n- Machine Learning\n%% kanban:settings\n```\n{}\n```\n%%\n'),
      note('Drawing.excalidraw.md', '---\nexcalidraw-plugin: parsed\n---\nMachine Learning\n'),
      note('Templates/Daily Template.md', 'Machine Learning <% tp.date.now() %>\n'),
      note('Machine Learning - Copy.md', 'Machine Learning copy.\n'),
      note('Machine Learning.md', 'See Daily Template, Board and Drawing.\n'),
      note('Reader.md', 'Machine Learning and Daily Template.\n')
    ];
    const { plans } = run(notes);
    for (const path of owned) {
      expect(plans.get(path)!.edits, path).toEqual([]);
      expect(plans.get(path)!.skipped, path).not.toBeNull();
    }
    expect(plans.get('Reader.md')!.inline.map((l) => l.title)).toEqual(['Machine Learning']);
    for (const plan of plans.values()) for (const e of plan.block) expect(owned).not.toContain(e.target);
  });

  it('a name a wikilink cannot carry is never a topic nor written; an underscore is fine', () => {
    const notes = [
      note('Garden_Shed.md', 'Next to the Potting Bench.\n'),
      note('C# Tricks.md', 'Mentions the Potting Bench.\n'),
      note('Potting Bench.md', 'x\n')
    ];
    const { plans } = run(notes);
    expect(plans.get('Potting Bench.md')!.block.map((e) => [e.title, e.link])).toEqual([['Garden_Shed', '[[Garden_Shed]]']]);
    expect(plans.get('C# Tricks.md')!.skipped).toBe('a name a link cannot carry');
    expect(plans.get('C# Tricks.md')!.edits).toEqual([]);
  });

  it('a conflict copy is known by its name', () => {
    expect(isConflictCopyName('Plan - Copy')).toBe(true);
    expect(isConflictCopyName('Plan - Copy (2)')).toBe(true);
    expect(isConflictCopyName('Plan-DESKTOP-9ABC123')).toBe(true);
    expect(isConflictCopyName('Plan-LAPTOP-XY12Z')).toBe(true);
    expect(isConflictCopyName('Plan-B', ['made-up-pc'])).toBe(false);
    expect(isConflictCopyName('Plan-made-up-pc', ['made-up-pc'])).toBe(true);
    expect(isConflictCopyName('Copy of things')).toBe(false);
  });
});

describe('the totals the preview shows', () => {
  it('counts notes to write, links, entries and every reason a note was skipped', () => {
    const notes: LinkNoteInput[] = [
      note('Garden Shed.md', 'x\n'),
      note('Potting Bench.md', 'Mentions Garden Shed.\n'),
      note('Far Away.md', null, false, 'in the cloud'),
      note('Busy Note.md', 'Mentions Garden Shed.\n', false, 'edited in the last 10 minutes')
    ];
    const totals = summarisePlans(planVaultLinks(notes, []));
    expect(totals.notes).toBe(4);
    expect(totals.toWrite).toBe(2);
    expect(totals.inlineLinks).toBe(1);
    // The bench's one topic (the shed), and the shed's two (the bench, and the busy note that mentions it).
    expect(totals.blockEntries).toBe(3);
    expect(totals.newBlocks).toBe(2);
    expect(totals.skipped).toEqual({ 'in the cloud': 1, 'edited in the last 10 minutes': 1 });
  });
});

describe('tags alone (William, 2026-12-05, option A): a rare tag, or two shared tags', () => {
  /** A vault of 50 tagged notes, with nothing in common but their tags. */
  const tagged = (path: string, tags: string[], body = 'x'): LinkNoteInput => note(path, `---\ntags: [${tags.join(', ')}]\n---\n${body}\n`);
  const vault = (): LinkNoteInput[] => {
    const notes: LinkNoteInput[] = [];
    // #common and #common2 on 40 notes each; #rareish on 5; #mid1 and #mid2 on 7 each.
    for (let k = 0; k < 36; k++) notes.push(tagged(`Filler/Filler ${String(k).padStart(2, '0')}.md`, ['common', 'common2']));
    notes.push(tagged('Solo One.md', ['common']), tagged('Solo Two.md', ['common']));
    notes.push(tagged('Weak One.md', ['common', 'common2']), tagged('Weak Two.md', ['common', 'common2']));
    notes.push(tagged('Pair One.md', ['rareish']), tagged('Pair Two.md', ['rareish']));
    for (let k = 0; k < 3; k++) notes.push(tagged(`Rare/Rare ${k}.md`, ['rareish']));
    notes.push(tagged('Twin One.md', ['mid1', 'mid2']), tagged('Twin Two.md', ['mid1', 'mid2']));
    for (let k = 0; k < 5; k++) notes.push(tagged(`Mid/Mid ${k}.md`, ['mid1', 'mid2']));
    notes.push(tagged('Mention One.md', ['common'], 'See Mention Two.'), tagged('Mention Two.md', ['common']));
    return notes;
  };
  const topics = (plans: Map<string, NoteLinkPlan>, path: string): string[] => plans.get(path)!.block.map((e) => e.title);

  it('rare is on at most max(3, 2% of the vault\'s notes)', () => {
    expect(rareTagLimit(10)).toBe(3);
    expect(rareTagLimit(210)).toBe(4);
    expect(rareTagLimit(1000)).toBe(20);
    expect(rareTagLimit(50, 0.1)).toBe(5);
  });

  it('one common tag, or two common tags worth little together, relate nothing', () => {
    const { plans } = run(vault(), { rareTagShare: 0.1 });
    expect(topics(plans, 'Solo One.md')).not.toContain('Solo Two');
    expect(topics(plans, 'Weak One.md')).not.toContain('Weak Two');
  });

  it('one rare tag relates two notes by itself, even below the score a link needs', () => {
    const { plans } = run(vault(), { rareTagShare: 0.1 });
    const entry = plans.get('Pair One.md')!.block.find((e) => e.title === 'Pair Two')!;
    expect(entry.why).toBe('shared tag `#rareish`');
    expect(entry.score).toBeLessThan(1);
    expect(entry.tagOnly).toBe(true);
    // With the vault's own share (2% of 50 notes: 3), five notes carry it and it is not rare.
    expect(topics(run(vault()).plans, 'Pair One.md')).not.toContain('Pair Two');
  });

  it('two shared tags that are worth it together relate two notes', () => {
    const { plans } = run(vault(), { rareTagShare: 0.1 });
    // Six notes carry both (a cap of 5 lists five of them); each is listed for the two tags.
    const block = plans.get('Twin One.md')!.block;
    expect(block).toHaveLength(5);
    for (const entry of block) expect(entry).toMatchObject({ why: 'shared tags `#mid1`, `#mid2`', tagOnly: true });
  });

  it('a topic with any other reason is not held to it', () => {
    const { plans } = run(vault(), { rareTagShare: 0.1 });
    const entry = plans.get('Mention One.md')!.block.find((e) => e.title === 'Mention Two')!;
    expect(entry.why).toBe('mentioned here, shared tag `#common`');
    expect(entry.tagOnly).toBe(false);
  });
});

describe('how many topics: 5 to 10, by how much the note is used (William, 2026-12-05)', () => {
  const NATO = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima'];
  /** A hub that mentions twelve notes, each touched at its own time; fans that mention the hub. */
  const hubVault = (hub: Partial<LinkNoteInput>, fans = 0, mentioned = NATO): LinkNoteInput[] => [
    ...NATO.map((name, k) => ({ ...note(`Gardens/${name} Garden.md`, 'x\n'), touchedMs: 1000 + k })),
    ...Array.from({ length: fans }, (_, k) => ({ ...note(`Fans/Fan Number ${k}.md`, 'See Central Station.\n'), touchedMs: 1 })),
    { ...note('Central Station.md', `${mentioned.map((n) => `${n} Garden`).join(', ')}.\n`), ...hub }
  ];
  const HUB = 'Central Station.md';

  it('the cap is 5 + round(5 x importance), from 5 to 10', () => {
    expect(capFor(0)).toBe(5);
    expect(capFor(1)).toBe(10);
    expect(capFor(0.5)).toBe(8);
    expect(capFor(0.29)).toBe(6);
    expect(capFor(-3)).toBe(5);
    expect(capFor(7)).toBe(10);
    expect(capFor(Number.NaN)).toBe(5);
  });

  it('each signal is ranked within the vault: the share of other notes below it, so a value everyone has ranks 0', () => {
    expect(percentileRanks([0, 0, 0, 5, 10])).toEqual([0, 0, 0, 0.75, 1]);
    expect(percentileRanks([7, 7, 7])).toEqual([0, 0, 0]);
    expect(percentileRanks([3])).toEqual([0]);
    expect(percentileRanks([1000, 1, 1_000_000])).toEqual([0.5, 0, 1]);
  });

  it('a note never opened, the oldest, with no backlinks: 5 topics', () => {
    const plan = run(hubVault({ touchedMs: 0 })).plans.get(HUB)!;
    expect(plan.cap).toBe(5);
    expect(plan.block).toHaveLength(5);
    expect(plan.importance).toMatchObject({ importance: 0, opens: 0, reads: 0, backlinks: 0, held: false });
  });

  it('the most opened, the latest touched, the most linked to: 10 topics', () => {
    const plan = run(hubVault({ opens: 40, reads: 2, touchedMs: 9999, touchedBy: 'visit' }, 2)).plans.get(HUB)!;
    expect(plan.cap).toBe(10);
    expect(plan.block).toHaveLength(10);
    expect(plan.importance).toMatchObject({ importance: 1, opens: 40, reads: 2, touchedMs: 9999, touchedBy: 'visit', backlinks: 2 });
  });

  it('visits and recency weigh 0.4 each, backlinks 0.2', () => {
    // Only the most opened: 0.4, so 7. Only the latest: 0.4, so 7. Only the most linked to: 0.2, so 6.
    expect(run(hubVault({ opens: 3, touchedMs: 0 })).plans.get(HUB)!.cap).toBe(7);
    expect(run(hubVault({ touchedMs: 9999 })).plans.get(HUB)!.cap).toBe(7);
    expect(run(hubVault({ touchedMs: 0 }, 2)).plans.get(HUB)!.cap).toBe(6);
  });

  it('the cap is never a floor: three topics are three', () => {
    const plan = run(hubVault({ opens: 40, touchedMs: 9999 }, 0, ['Alpha', 'Bravo', 'Charlie'])).plans.get(HUB)!;
    expect(plan.cap).toBeGreaterThan(5);
    expect(plan.block.map((e) => e.title)).toEqual(['Alpha Garden', 'Bravo Garden', 'Charlie Garden']);
  });

  it('a block is not rewritten when its cap moves by one; it is when the cap moves by two, or its topics change', () => {
    const first = run(hubVault({ touchedMs: 0 }));
    expect(first.plans.get(HUB)!.block).toHaveLength(5);
    const history: LinkHistory = { links: new Map(), blocks: new Set([HUB.toLowerCase()]), caps: new Map([[HUB.toLowerCase(), 5]]) };
    const written = (hub: Partial<LinkNoteInput>, text?: string): LinkNoteInput[] =>
      hubVault(hub).map((n) => ({ ...n, text: n.path === HUB && text !== undefined ? text : first.out.get(n.path)! }));

    // Newer than six of the twelve: recency 0.5, importance 0.2, cap 6. Held at 5: nothing to write.
    const nudged = run(written({ touchedMs: 1005.5 }), {}, history).plans.get(HUB)!;
    expect(nudged.importance.cap).toBe(6);
    expect(nudged).toMatchObject({ cap: 5, blockAction: 'same', edits: [] });
    expect(nudged.importance.held).toBe(true);
    // Without the history of the last write there is nothing to hold to.
    expect(run(written({ touchedMs: 1005.5 })).plans.get(HUB)!.block).toHaveLength(6);

    // The latest of all: importance 0.4, cap 7, two from 5. Rewritten with 7.
    const moved = run(written({ touchedMs: 9999 }), {}, history).plans.get(HUB)!;
    expect(moved).toMatchObject({ cap: 7, blockAction: 'replace' });
    expect(moved.block).toHaveLength(7);

    // The cap held, but a topic is gone: rewritten, still with 5.
    const hubText = first.out.get(HUB)!.replace('[[Alpha Garden]], ', '');
    const lost = run(written({ touchedMs: 1005.5 }, hubText), {}, history).plans.get(HUB)!;
    expect(lost).toMatchObject({ cap: 5, blockAction: 'replace' });
    expect(lost.block.map((e) => e.title)).not.toContain('Alpha Garden');
    expect(lost.block).toHaveLength(5);
  });

  it('the totals count caps, full blocks and topics on tags alone', () => {
    const plans = planVaultLinks(hubVault({ touchedMs: 0 }));
    const totals = summarisePlans(plans);
    expect(totals.caps['5']).toBeGreaterThan(0);
    expect(totals.atCap).toBe(1);
    expect(totals.tagOnlyEntries).toBe(0);
  });
});

describe('bounded', () => {
  it('plans a vault of 2,000 notes in seconds', () => {
    const words = ['river', 'garden', 'engine', 'violin', 'marble', 'harbor', 'lantern', 'meadow', 'copper', 'falcon', 'quartz', 'timber', 'saddle', 'glacier', 'canyon', 'orchid'];
    const cap = (w: string): string => `${w[0]!.toUpperCase()}${w.slice(1)}`;
    const notes: LinkNoteInput[] = [];
    for (let k = 0; k < 2000; k++) {
      const title = `${cap(words[k % 16]!)} ${cap(words[Math.floor(k / 16) % 16]!)} ${k}`;
      const body = Array.from({ length: 80 }, (_, j) => `w${(k * 31 + j * 17) % 2500}`).join(' ');
      const mention = `${cap(words[(k + 1) % 16]!)} ${cap(words[Math.floor((k + 1) / 16) % 16]!)} ${k + 1}`;
      notes.push(note(`F${k % 20}/${title}.md`, `---\ntags: [t${k % 40}]\n---\n${body}\nSee ${mention}.\n`));
    }
    const started = performance.now();
    const plans = planVaultLinks(notes, []);
    const ms = performance.now() - started;
    expect(plans).toHaveLength(2000);
    expect(plans.filter((p) => p.inline.length > 0).length).toBeGreaterThan(1500);
    expect(ms).toBeLessThan(20_000);
  }, 60_000);
});
