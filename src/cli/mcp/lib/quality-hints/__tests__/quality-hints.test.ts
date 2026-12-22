import type { JsonBlock } from '../../../../../types/json-guide.types';
import type { ContentJson } from '../../../../../types/package.types';
import { blockHints, currentQualityHints, guideHints, mutationQualityHints, type GuideKind } from '../index';

const guide = (...blocks: unknown[]): ContentJson => ({ id: 'g', title: 'G', blocks }) as unknown as ContentJson;
const md = (content: string, id = 'md'): JsonBlock => ({ type: 'markdown', id, content }) as JsonBlock;
const step = (extra: Record<string, unknown> = {}) => ({
  action: 'highlight',
  reftarget: '[data-testid="x"]',
  requirements: ['on-page:/x'],
  ...extra,
});
const interactive = (extra: Record<string, unknown> = {}): JsonBlock =>
  ({ type: 'interactive', id: 'i', content: 'Click', ...step(extra) }) as JsonBlock;
const multistep = (steps: unknown[]): JsonBlock => ({ type: 'multistep', id: 'm', content: 'Do', steps }) as JsonBlock;
const callout = (id: string): JsonBlock => ({ type: 'callout', id, title: 'T', content: 'c' }) as JsonBlock;
const section = (title: string, ...blocks: unknown[]): JsonBlock =>
  ({ type: 'section', id: 's', title, blocks }) as JsonBlock;

const codes = (content: ContentJson) => blockHints(content).map((h) => h.code);
const guideCodes = (content: ContentJson, kind?: GuideKind) => guideHints(content, kind).map((h) => h.code);

const anchor = { ...interactive({ action: 'navigate', requirements: [] }), id: 'anchor' } as JsonBlock;

type Case = [rule: string, flagged: JsonBlock, clean: JsonBlock];

const para = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph ${i}.`).join('\n\n');

describe('block rules', () => {
  const cases: Case[] = [
    ['NOOP_STEP', interactive({ action: 'noop' }), interactive()],
    ['SINGLE_STEP_MULTISTEP', multistep([step()]), multistep([step(), step()])],
    [
      'MISSING_ON_PAGE',
      interactive({ action: 'button', requirements: [] }),
      interactive({ requirements: ['on-page:/x'] }),
    ],
    [
      'MISSING_ON_PAGE',
      multistep([step({ action: 'button', requirements: [] }), step()]),
      interactive({ action: 'navigate', requirements: [] }),
    ],
    [
      'TEXT_SELECTOR',
      interactive({ reftarget: 'input[placeholder="Save"]' }),
      interactive({ reftarget: 'grafana:nav/save' }),
    ],
    [
      'TEXT_SELECTOR',
      interactive({ reftarget: 'Save dashboard' }),
      interactive({ action: 'button', reftarget: 'Save dashboard' }),
    ],
    [
      'TEXT_SELECTOR',
      multistep([step({ reftarget: 'input[title="Save"]' }), step()]),
      interactive({ reftarget: '[data-testid="TODO-save"]', content: '**⚠️ TODO: add the selector for save**' }),
    ],
    [
      'PLACEHOLDER_LEAD_MISSING',
      interactive({ reftarget: '[data-testid="TODO-save"]' }),
      interactive({ reftarget: '[data-testid="TODO-save"]', content: '**⚠️ TODO: add the selector for save**' }),
    ],
    [
      'PLACEHOLDER_LEAD_ORPHANED',
      interactive({ content: '**⚠️ TODO: add the selector for save** Click save' }),
      interactive({ content: 'Click save' }),
    ],
    [
      'PLACEHOLDER_LEAD_MISSING',
      multistep([
        step({ reftarget: '[data-testid="TODO-save"]', description: '**⚠️ TODO: add the selector for save**' }),
        step(),
      ]),
      {
        ...multistep([step({ reftarget: '[data-testid="TODO-save"]' }), step()]),
        content: '**⚠️ TODO: add the selector for save** Do',
      } as JsonBlock,
    ],
    [
      'PLACEHOLDER_LEAD_ORPHANED',
      { ...multistep([step(), step()]), content: '**⚠️ TODO: add the selector for save** Do' } as JsonBlock,
      {
        ...multistep([step({ reftarget: '[data-testid="TODO-save"]' }), step()]),
        content: '**⚠️ TODO: add the selector for save** Do',
      } as JsonBlock,
    ],
    [
      'PLACEHOLDER_LEAD_ORPHANED',
      {
        type: 'code-block',
        id: 'c',
        content: '**⚠️ TODO: add the selector for editor**',
        reftarget: '.editor',
      } as JsonBlock,
      {
        type: 'code-block',
        id: 'c',
        content: '**⚠️ TODO: add the selector for editor**',
        reftarget: '[data-testid="TODO-editor"]',
      } as JsonBlock,
    ],
    [
      'PLACEHOLDER_UNRESOLVED',
      {
        type: 'code-block',
        id: 'c',
        content: '**⚠️ TODO: add the selector for editor**',
        reftarget: '[data-testid="TODO-editor"]',
      } as JsonBlock,
      {
        type: 'code-block',
        id: 'c',
        reftarget: '.editor',
      } as JsonBlock,
    ],
    [
      'PLACEHOLDER_UNRESOLVED',
      multistep([step({ reftarget: '[data-testid="TODO-save"]' }), step()]),
      interactive({ reftarget: '[data-testid="save"]' }),
    ],
    ['HTML_STYLING', { type: 'html', id: 'h', content: '<p>x</p>' } as JsonBlock, md('plain')],
    ['HTML_STYLING', md('<span style="color:red">x</span>'), md('<kbd>x</kbd>')],
    ['NUMBERED_SECTION_TITLE', section('1. Create'), section('Create')],
    ['NUMBERED_SECTION_TITLE', section('step 2: Create'), section('Stepping up')],
    ['LONG_PARAGRAPH', md(Array(131).fill('word').join(' ')), md(Array(130).fill('word').join(' '))],
    ['PARAGRAPH_RUN', md(para(4)), md(`${para(3)}\n\n## Heading\n\n${para(3)}`)],
    ['CODE_FENCE_NO_LANG', md('```\nx\n```'), md('```yaml\nx\n```')],
    [
      'PROSE_UI_STEP',
      section('S', md('Intro.', 'a'), md('Click **Add new panel**, then select **Time series**.', 'b')),
      section('S', md('Intro.', 'a'), md('Panels are built from **queries**.', 'b')),
    ],
    [
      'PROSE_UI_STEP',
      section('S', md('Click **Save** to continue.', 'a')),
      section('S', md('Here is the **Save** button.', 'a')),
    ],
    [
      'MISSING_VERIFY',
      interactive({ action: 'button', reftarget: 'Save dashboard' }),
      interactive({ action: 'button', reftarget: 'Save dashboard', verify: 'on-page:/d/x' }),
    ],
    [
      'MISSING_VERIFY',
      interactive({ content: 'Save dashboard' }),
      interactive({ content: 'Save dashboard', verify: 'on-page:/d/x' }),
    ],
    [
      'EDITOR_CODE_IN_MARKDOWN',
      section('S', md('Enter this query in the editor:\n\n```sql\nSELECT 1\n```')),
      section('S', md('Example output:\n\n```sql\nSELECT 1\n```')),
    ],
    [
      'CONDITIONAL_NO_REFTARGET',
      {
        type: 'conditional',
        id: 'c',
        conditions: ['is-admin || !exists-reftarget'],
        whenTrue: [md('a')],
        whenFalse: [],
      },
      {
        type: 'conditional',
        id: 'c',
        conditions: ['exists-reftarget'],
        reftarget: '[data-testid="x"]',
        whenTrue: [md('a')],
        whenFalse: [],
      },
    ],
    [
      'CONDITIONAL_NO_REFTARGET',
      { type: 'conditional', id: 'c', conditions: ['exists-reftarget'], whenTrue: [md('a')], whenFalse: [] },
      { type: 'conditional', id: 'c', conditions: ['exists:[data-testid="x"]'], whenTrue: [md('a')], whenFalse: [] },
    ],
    [
      'CONDITIONAL_EMPTY_BRANCHES',
      { type: 'conditional', id: 'c', conditions: ['is-admin'], whenTrue: [], whenFalse: [] },
      { type: 'conditional', id: 'c', conditions: ['is-admin'], whenTrue: [], whenFalse: [md('a')] },
    ],
    ['ADJACENT_SECTIONS', section('A'), section('A')],
    ['ADJACENT_VISUALS', { type: 'divider', id: 'd1' } as JsonBlock, { type: 'divider', id: 'd1' } as JsonBlock],
  ];

  it('does not flag MISSING_VERIFY on multistep or guided steps, which cannot carry verify', () => {
    const steps = [
      step({ action: 'button', reftarget: 'Save dashboard' }),
      step({ description: 'Save the dashboard' }),
    ];
    const guided = { type: 'guided', id: 'g', content: 'Do', steps } as unknown as JsonBlock;
    expect(codes(guide(multistep(steps)))).not.toContain('MISSING_VERIFY');
    expect(codes(guide(guided))).not.toContain('MISSING_VERIFY');
  });

  it.each(cases)('%s flags and clears', (rule, flagged, clean) => {
    const wrap = (block: JsonBlock) =>
      rule === 'ADJACENT_VISUALS' || rule === 'ADJACENT_SECTIONS'
        ? guide(
            block,
            block === flagged ? (rule === 'ADJACENT_SECTIONS' ? section('B') : callout('c2')) : md('between')
          )
        : rule === 'MISSING_ON_PAGE'
          ? guide(anchor, block)
          : guide(block);
    expect(codes(wrap(flagged))).toContain(rule);
    expect(codes(wrap(clean))).not.toContain(rule);
  });

  it('reports the sub-path of a flagged step and falls back to the path for an unidentified block', () => {
    const hints = blockHints(guide(multistep([step(), step({ reftarget: '[data-testid="TODO-x"]' })])));
    expect(hints.find((h) => h.code === 'PLACEHOLDER_UNRESOLVED')).toMatchObject({
      blockId: 'm',
      path: 'blocks[0].steps[1].reftarget',
    });
    expect(blockHints(guide({ type: 'markdown', content: '<p class="a">x</p>' }))[0]?.blockId).toBe('blocks[0]');
  });
});

describe('guide rules', () => {
  const ok = [md('# Title\n\nIntro.', 'a'), md('## One\n\nText.', 'b'), md('Summary.', 'z')];

  it('CLOSING_SUMMARY', () => {
    expect(guideCodes(guide(md('# T'), callout('c')))).toContain('CLOSING_SUMMARY');
    expect(guideCodes(guide(...ok))).not.toContain('CLOSING_SUMMARY');
  });

  it('SMALL_SECTION', () => {
    const steps = [md('lead'), md('one'), md('two')];
    expect(guideCodes(guide(md('# T'), section('S', md('lead'), md('one')), md('end')))).toContain('SMALL_SECTION');
    expect(guideCodes(guide(md('# T'), section('S', ...steps), md('end')))).not.toContain('SMALL_SECTION');
  });

  it('CALLOUTS_PER_TOPIC', () => {
    const two = guide(md('# T'), md('## A'), callout('c1'), callout('c2'), md('end'));
    const split = guide(md('# T'), md('## A'), callout('c1'), md('## B'), callout('c2'), md('end'));
    expect(guideHints(two).filter((h) => h.code === 'CALLOUTS_PER_TOPIC')).toEqual([
      expect.objectContaining({ blockId: 'c2' }),
    ]);
    expect(guideCodes(split)).not.toContain('CALLOUTS_PER_TOPIC');
  });

  describe('CALLOUTS_PER_TOPIC', () => {
    const flagged = (content: ContentJson) =>
      guideHints(content)
        .filter((h) => h.code === 'CALLOUTS_PER_TOPIC')
        .map((h) => h.blockId);

    const conditional = (whenTrue: unknown[], whenFalse: unknown[]) =>
      ({ type: 'conditional', id: 'cond', conditions: ['is-admin'], whenTrue, whenFalse }) as JsonBlock;
    const collapsible = (...blocks: unknown[]) => ({ type: 'collapsible', id: 'col', blocks }) as JsonBlock;
    const assistant = (...blocks: unknown[]) =>
      ({ type: 'assistant', id: 'asst', assistantType: 'block', blocks }) as unknown as JsonBlock;
    const sectionNamed = (id: string, ...blocks: unknown[]) => ({ ...section(id, ...blocks), id }) as JsonBlock;

    it('flags a second callout between the same ## headings', () => {
      expect(flagged(guide(md('## A'), callout('c1'), callout('c2')))).toEqual(['c2']);
    });

    it('starts a new topic at a markdown block with a ## line', () => {
      expect(flagged(guide(md('## A'), callout('c1'), md('## B'), callout('c2')))).toEqual([]);
    });

    it('gives each of four sibling sections its own count', () => {
      const sections = ['a', 'b', 'c', 'd'].map((id) => sectionNamed(id, callout(`c-${id}`)));
      expect(flagged(guide(...sections))).toEqual([]);
    });

    it('still flags two callouts inside one section', () => {
      expect(flagged(guide(sectionNamed('a', callout('c1'), callout('c2'))))).toEqual(['c2']);
    });

    it('leaves the outer count unchanged after a section', () => {
      expect(flagged(guide(md('## A'), sectionNamed('s', callout('c1')), callout('c2')))).toEqual([]);
      expect(flagged(guide(md('## A'), callout('c1'), sectionNamed('s', callout('c2')), callout('c3')))).toEqual([
        'c3',
      ]);
    });

    it('resets inside a section at a ## that is a direct child of it', () => {
      expect(flagged(guide(sectionNamed('s', callout('c1'), md('## B'), callout('c2'))))).toEqual([]);
    });

    it('does not let a ## inside a section reset the outer count', () => {
      const inner = sectionNamed('s', md('## Inner'), callout('c2'));
      expect(flagged(guide(md('## A'), callout('c1'), inner, callout('c3')))).toEqual(['c3']);
    });

    it.each([
      ['a collapsible', collapsible],
      ['an assistant', assistant],
    ])('does not reset the enclosing count at a ## inside %s', (_name, wrap) => {
      expect(flagged(guide(md('## A'), callout('c1'), wrap(md('## B')), callout('c2')))).toEqual(['c2']);
    });

    it('does not reset the enclosing count at a ## inside a conditional branch', () => {
      const branch = conditional([md('## B')], []);
      expect(flagged(guide(md('## A'), callout('c1'), branch, callout('c2')))).toEqual(['c2']);
    });

    it('counts each conditional branch separately', () => {
      expect(flagged(guide(conditional([callout('t')], [callout('f')])))).toEqual([]);
    });

    it('continues after a conditional with the larger branch count', () => {
      expect(flagged(guide(conditional([callout('t')], [callout('f')]), callout('later')))).toEqual(['later']);
      expect(flagged(guide(callout('c1'), conditional([callout('t')], [])))).toEqual(['t']);
    });

    it('treats a display:section conditional as its own topic', () => {
      const sectioned = (id: string) =>
        ({
          type: 'conditional',
          id,
          conditions: ['is-admin'],
          display: 'section',
          whenTrue: [callout(`t-${id}`)],
          whenFalse: [callout(`f-${id}`)],
        }) as unknown as JsonBlock;
      expect(flagged(guide(...['a', 'b', 'c', 'd'].map(sectioned)))).toEqual([]);
      expect(flagged(guide(md('## A'), callout('c1'), sectioned('x'), callout('c2')))).toEqual(['c2']);
      expect(flagged(guide(md('## A'), sectioned('x'), callout('c1')))).toEqual([]);
    });

    it('does not reset at a divider', () => {
      const divider = { type: 'divider', id: 'd' } as JsonBlock;
      expect(flagged(guide(callout('c1'), divider, callout('c2')))).toEqual(['c2']);
    });
  });

  it('UNANCHORED_FIRST_STEP', () => {
    const first = (extra: Record<string, unknown>) => guide(md('# T'), interactive({ requirements: [], ...extra }));
    expect(guideCodes(first({ action: 'button' }))).toContain('UNANCHORED_FIRST_STEP');
    expect(guideCodes(first({ action: 'highlight' }))).toContain('UNANCHORED_FIRST_STEP');
    expect(guideCodes(guide(md('# T'), interactive({ action: 'navigate', requirements: [] })))).not.toContain(
      'UNANCHORED_FIRST_STEP'
    );
    expect(guideCodes(guide(md('# T'), interactive()))).not.toContain('UNANCHORED_FIRST_STEP');
  });
});

describe('kind rules', () => {
  const quiz = { type: 'quiz', id: 'q', question: 'Q', choices: [] };

  it('TEACH_NO_QUIZ', () => {
    expect(guideCodes(guide(md('# T')), 'teach')).toContain('TEACH_NO_QUIZ');
    expect(guideCodes(guide(md('# T'), quiz), 'teach')).not.toContain('TEACH_NO_QUIZ');
  });

  it('WALKTHROUGH_NO_INTERACTIVE', () => {
    expect(guideCodes(guide(md('# T')), 'walkthrough')).toContain('WALKTHROUGH_NO_INTERACTIVE');
    expect(guideCodes(guide(md('# T'), multistep([step(), step()])), 'walkthrough')).not.toContain(
      'WALKTHROUGH_NO_INTERACTIVE'
    );
  });

  it('REFERENCE_HAS_INTERACTIVE', () => {
    expect(guideCodes(guide(md('# T'), interactive()), 'reference')).toContain('REFERENCE_HAS_INTERACTIVE');
    expect(guideCodes(guide(md('# T')), 'reference')).not.toContain('REFERENCE_HAS_INTERACTIVE');
  });

  it('skips kind checks and says so when no kind is given', () => {
    const codesWithoutKind = guideCodes(guide(md('# T')));
    expect(codesWithoutKind).toContain('KIND_NOT_GIVEN');
    expect(codesWithoutKind).not.toContain('TEACH_NO_QUIZ');
    expect(guideCodes(guide(md('# T')), 'teach')).not.toContain('KIND_NOT_GIVEN');
  });

  it('leaves KIND_NOT_GIVEN out of a session, whose kind was required at creation', () => {
    expect(guideHints(guide(md('# T')), undefined, true).map((h) => h.code)).not.toContain('KIND_NOT_GIVEN');
  });
});

describe('verified selectors', () => {
  const labelled = interactive({ reftarget: 'input[placeholder="Save"]' });
  const verified = new Set(['input[placeholder="Save"]']);

  it('does not flag a selector in the verified set', () => {
    expect(blockHints(guide(labelled), verified).map((h) => h.code)).not.toContain('TEXT_SELECTOR');
  });

  it('flags the same selector when it is not in the set', () => {
    expect(blockHints(guide(labelled), new Set(['other'])).map((h) => h.code)).toContain('TEXT_SELECTOR');
  });

  it('flags it as before when no set is given', () => {
    expect(codes(guide(labelled))).toContain('TEXT_SELECTOR');
  });
});

describe('MISSING_VERIFY', () => {
  const save = (extra: Record<string, unknown>) =>
    interactive({ action: 'button', reftarget: 'Save dashboard', content: 'Save it', ...extra });

  it('skips a step that does not perform its action, and still flags a doIt save', () => {
    expect(codes(guide(save({ doIt: false })))).not.toContain('MISSING_VERIFY');
    expect(codes(guide(save({ doIt: true })))).toContain('MISSING_VERIFY');
  });
});

describe('on-page from a conditional section config', () => {
  const bare = { type: 'interactive', id: 'i', action: 'button', reftarget: '[data-testid="x"]', content: 'Do it' };
  const conditional = (branch: 'whenTrue' | 'whenFalse'): JsonBlock =>
    ({
      type: 'conditional',
      id: 'c',
      conditions: ['is-admin'],
      display: 'section',
      whenTrue: branch === 'whenTrue' ? [bare] : [],
      whenFalse: branch === 'whenFalse' ? [bare] : [],
      whenTrueSectionConfig: { requirements: ['on-page:/x'] },
    }) as unknown as JsonBlock;

  it('credits the config of the branch the step is in, and only that one', () => {
    const inTrue = codes(guide(anchor, conditional('whenTrue')));
    expect(inTrue).not.toContain('MISSING_ON_PAGE');
    expect(guideCodes(guide(conditional('whenTrue')))).not.toContain('UNANCHORED_FIRST_STEP');
    const inFalse = codes(guide(anchor, conditional('whenFalse')));
    expect(inFalse).toContain('MISSING_ON_PAGE');
    expect(guideCodes(guide(conditional('whenFalse')))).toContain('UNANCHORED_FIRST_STEP');
  });
});

describe('PROSE_UI_STEP sentences', () => {
  const flaggedProse = (content: string) =>
    codes(guide(section('S', md('Intro.'), { type: 'markdown', id: 'p', content } as JsonBlock))).includes(
      'PROSE_UI_STEP'
    );

  it('flags only a sentence that opens with a UI verb and has a bold label', () => {
    expect(flaggedProse('Click **Save**.')).toBe(true);
    expect(flaggedProse('The **Add** panel is blue.')).toBe(false);
    expect(flaggedProse('You can now **add** panels.')).toBe(false);
  });
});

describe('first action anchors', () => {
  const missing = (...blocks: unknown[]) =>
    blockHints(guide(...blocks))
      .filter((h) => h.code === 'MISSING_ON_PAGE')
      .map((h) => h.blockId);
  const later = { ...interactive({ requirements: [] }), id: 'j' };

  it('leaves the guide first action to UNANCHORED_FIRST_STEP and asks for on-page on later steps', () => {
    expect(missing(interactive({ requirements: [] }), later)).toEqual(['j']);
    expect(missing(anchor, later)).toEqual(['j']);
  });

  it('gives a first highlight on a permanent fixture only UNANCHORED_FIRST_STEP', () => {
    const fixture = interactive({ requirements: [], reftarget: '[data-testid="data-testid Nav menu"]' });
    const content = guide(md('# T'), fixture, md('end'));
    expect(missing(...(content.blocks as unknown[]))).toEqual([]);
    expect(guideCodes(content)).toContain('UNANCHORED_FIRST_STEP');
  });
});

describe('SMALL_SECTION kind', () => {
  it('counts a reference section markdown children without dropping a lead-in', () => {
    const sec = section('S', md('One.'), md('Two.'));
    expect(guideCodes(guide(sec), 'walkthrough')).toContain('SMALL_SECTION');
    expect(guideCodes(guide(sec), 'reference')).not.toContain('SMALL_SECTION');
  });
});

describe('one-step blocks', () => {
  it('flags a one-step multistep but not a one-step guided block', () => {
    const guided = { type: 'guided', id: 'g', content: 'Do', steps: [step()] } as unknown as JsonBlock;
    expect(codes(guide(multistep([step()])))).toContain('SINGLE_STEP_MULTISTEP');
    expect(codes(guide(guided))).not.toContain('SINGLE_STEP_MULTISTEP');
  });
});

describe('markdown chunks', () => {
  it('keeps a longer or different fence open until its own closer', () => {
    expect(codes(guide(md('````md\n```js\nx\n```\n````')))).not.toContain('CODE_FENCE_NO_LANG');
    expect(codes(guide(md('```js\n~~~\nx\n```\n\n```js\ny\n```')))).not.toContain('CODE_FENCE_NO_LANG');
    expect(codes(guide(md('```\nx\n```')))).toContain('CODE_FENCE_NO_LANG');
  });

  it('does not read a navigate url as a text selector', () => {
    expect(
      blockHints(guide(interactive({ action: 'navigate', reftarget: '/alerting/new?title=x' })), new Set()).map(
        (h) => h.code
      )
    ).not.toContain('TEXT_SELECTOR');
  });

  it('reads a long paragraph right after a heading as its own paragraph', () => {
    const long = Array(131).fill('word').join(' ');
    expect(codes(guide(md(`## Heading\n${long}`)))).toContain('LONG_PARAGRAPH');
    expect(codes(guide(md(`| a | b |\n${long}`)))).toContain('LONG_PARAGRAPH');
  });

  it('does not read a lead line plus a list as one long paragraph', () => {
    const list = Array.from(
      { length: 20 },
      (_, i) => `- item ${i} has about a dozen words in it to make the list long`
    );
    expect(codes(guide(md(`Steps to follow:\n${list.join('\n')}`)))).not.toContain('LONG_PARAGRAPH');
  });

  it('lets a list between paragraphs reset the paragraph run', () => {
    expect(codes(guide(md('One.\n\nTwo.\n\nThen do these:\n- a\n- b\n\nFour.')))).not.toContain('PARAGRAPH_RUN');
  });
});

describe('UNVERIFIED_SELECTOR', () => {
  const verified = new Set(['[data-testid="real"]', "[data-testid='real']"]);
  const flagged = (block: JsonBlock, set: ReadonlySet<string> | undefined = verified) =>
    blockHints(guide(block), set).map((h) => h.code);
  const flaggedUnloaded = (block: JsonBlock) => blockHints(guide(block)).map((h) => h.code);

  it('flags a guessed selector once the index is loaded', () => {
    const hints = blockHints(guide(interactive({ reftarget: '[data-testid="made-up"]' })), verified);
    expect(hints.map((h) => h.code)).toContain('UNVERIFIED_SELECTOR');
    expect(hints.find((h) => h.code === 'UNVERIFIED_SELECTOR')?.path).toMatch(/reftarget$/);
  });

  it('resolves an unpadded bare grafana: path through the index, without admitting padded or compound selectors', () => {
    const set = new Set(['{grafana:components.RefreshPicker.runButton}', "{grafana:components.Menu.item('a')}"]);
    const target = (reftarget: string) => flagged(interactive({ reftarget }), set);
    const verifiedPath = 'grafana:components.RefreshPicker.runButton';
    expect(target(verifiedPath)).not.toContain('UNVERIFIED_SELECTOR');
    expect(target(`  ${verifiedPath}  `)).toContain('UNVERIFIED_SELECTOR');
    expect(target(`\t${verifiedPath}\n`)).toContain('UNVERIFIED_SELECTOR');
    expect(target('grafana:components.Menu.item("a")')).not.toContain('UNVERIFIED_SELECTOR');
    expect(target('  grafana:components.Invented.path\t')).toContain('UNVERIFIED_SELECTOR');
    expect(target(`${verifiedPath}\tbutton`)).toContain('UNVERIFIED_SELECTOR');
    expect(target(`  ${verifiedPath} button `)).toContain('UNVERIFIED_SELECTOR');
  });

  it('accepts a bare grafana: path when the index holds its braced token, and still flags an invented path', () => {
    const set = new Set(['{grafana:components.RefreshPicker.runButton}']);
    const target = (reftarget: string) => flagged(interactive({ reftarget }), set);
    expect(target('grafana:components.RefreshPicker.runButton')).not.toContain('UNVERIFIED_SELECTOR');
    expect(target('{grafana:components.RefreshPicker.runButton}')).not.toContain('UNVERIFIED_SELECTOR');
    expect(target('grafana:components.Invented.path')).toContain('UNVERIFIED_SELECTOR');
    expect(target('grafana:components.RefreshPicker.runButton button')).toContain('UNVERIFIED_SELECTOR');
  });

  it('flags a guessed selector on a multistep step', () => {
    expect(flagged(multistep([step({ reftarget: '[data-testid="made-up"]' }), step()]))).toContain(
      'UNVERIFIED_SELECTOR'
    );
  });

  it('does not flag a verified selector, whatever the quote style or spacing', () => {
    expect(flagged(interactive({ reftarget: '[data-testid="real"]' }))).not.toContain('UNVERIFIED_SELECTOR');
    expect(flagged(interactive({ reftarget: "[data-testid='real']" }))).not.toContain('UNVERIFIED_SELECTOR');
    expect(flagged(interactive({ reftarget: '  [data-testid="real"]  ' }))).not.toContain('UNVERIFIED_SELECTOR');
    const single = new Set(["[data-testid='a'], [data-testid='b']"]);
    expect(flagged(interactive({ reftarget: '[data-testid="a"],   [data-testid="b"]' }), single)).not.toContain(
      'UNVERIFIED_SELECTOR'
    );
  });

  it('does not flag a placeholder or a navigate target', () => {
    expect(flagged(interactive({ reftarget: '[data-testid="TODO-save"]' }))).not.toContain('UNVERIFIED_SELECTOR');
    expect(flagged(interactive({ action: 'navigate', reftarget: '/dashboards' }))).not.toContain('UNVERIFIED_SELECTOR');
  });

  it('verifies a grafana: path against the step index, bare or embedded', () => {
    const used = 'grafana:components.RefreshPicker.runButtonV2';
    const invented = 'grafana:components.Invented.nothing';
    const index = new Set([used, `div {${used}}`]);
    expect(flagged(interactive({ reftarget: invented }), index)).toContain('UNVERIFIED_SELECTOR');
    expect(flagged(interactive({ reftarget: `div {${invented}}` }), index)).toContain('UNVERIFIED_SELECTOR');
    expect(flagged(interactive({ reftarget: used }), index)).not.toContain('UNVERIFIED_SELECTOR');
    expect(flagged(interactive({ reftarget: `div {${used}}` }), index)).not.toContain('UNVERIFIED_SELECTOR');
  });

  it('says nothing while the index is not loaded', () => {
    expect(flaggedUnloaded(interactive({ reftarget: '[data-testid="made-up"]' }))).not.toContain('UNVERIFIED_SELECTOR');
  });

  it('leaves a text selector to TEXT_SELECTOR alone', () => {
    const codesFor = flagged(interactive({ reftarget: 'input[placeholder="Save"]' }));
    expect(codesFor).toContain('TEXT_SELECTOR');
    expect(codesFor).not.toContain('UNVERIFIED_SELECTOR');
  });
});

describe('runner', () => {
  it('reports only hints that are new after the edit', () => {
    const before = guide(multistep([step()]));
    const after = guide(multistep([step()]), md('more'));
    expect(mutationQualityHints(before, after)).toBeUndefined();
    expect(mutationQualityHints(guide(), before)?.blocks.map((h) => h.code)).toEqual(['SINGLE_STEP_MULTISTEP']);
  });

  describe('after an earlier sibling is removed', () => {
    const verified = new Set(['[data-testid="x"]']);
    const flaggedBlock = (): JsonBlock =>
      ({ ...multistep([step({ reftarget: '[data-testid="bad"]' }), step()]), id: 'ms' }) as JsonBlock;

    it('does not re-report a hint on a block that only moved, and still emits its full path', () => {
      const before = guide(md('x', 'first'), flaggedBlock());
      expect(mutationQualityHints(guide(), before, verified)?.blocks.map((h) => h.path)).toEqual([
        'blocks[1].steps[0].reftarget',
      ]);
      expect(mutationQualityHints(before, guide(flaggedBlock()), verified)).toBeUndefined();
    });
  });

  describe('a block that already has an unverified selector', () => {
    const verified = new Set(['[data-testid="real"]']);
    const bad = (id: string) => ({ reftarget: `[data-testid="${id}"]` });
    const newCodes = (before: ContentJson, after: ContentJson) =>
      mutationQualityHints(before, after, verified)?.blocks.map((h) => `${h.code}@${h.path}`);

    it('reports a second unverified step added to the block', () => {
      const before = guide(multistep([step(bad('a')), step({ reftarget: '[data-testid="real"]' })]));
      const after = guide(multistep([step(bad('a')), step({ reftarget: '[data-testid="real"]' }), step(bad('b'))]));
      expect(newCodes(before, after)).toEqual(['UNVERIFIED_SELECTOR@blocks[0].steps[2].reftarget']);
    });

    it('reports a different invented selector swapped in for the bad one', () => {
      expect(newCodes(guide(interactive(bad('a'))), guide(interactive(bad('b'))))).toEqual([
        'UNVERIFIED_SELECTOR@blocks[0].reftarget',
      ]);
    });

    it('reports a different invented selector on one step of a multistep', () => {
      const before = guide(multistep([step(bad('a')), step()]));
      const after = guide(multistep([step(bad('b')), step()]));
      expect(newCodes(before, after)).toEqual(['UNVERIFIED_SELECTOR@blocks[0].steps[0].reftarget']);
    });

    it('stays quiet when the same bad selector is left alone', () => {
      const before = guide(interactive(bad('a')));
      expect(
        mutationQualityHints(before, guide({ ...interactive(bad('a')), content: 'Click it' }), verified)
      ).toBeUndefined();
    });
  });

  it('returns every hint the edit introduced', () => {
    const noisy = guide(...Array.from({ length: 8 }, (_, i) => ({ ...interactive({ action: 'noop' }), id: `n${i}` })));
    const hints = mutationQualityHints(guide(), noisy);
    expect(hints?.blocks).toHaveLength(blockHints(noisy).length);
    expect(hints?.blocks.length).toBeGreaterThan(5);
  });

  it('returns the full current list with guide hints first and no cap', () => {
    const noisy = guide(
      md('x'),
      ...Array.from({ length: 8 }, (_, i) => ({ ...interactive({ action: 'noop' }), id: `n${i}` }))
    );
    const hints = currentQualityHints(noisy);
    expect(Object.keys(hints ?? {})).toEqual(['guide', 'blocks']);
    expect(hints?.guide.map((h) => h.code)).toContain('KIND_NOT_GIVEN');
    expect(hints?.blocks.length).toBeGreaterThan(5);
  });
});

describe('rule scopes and guide alignment', () => {
  const sectionOf = (...blocks: unknown[]): JsonBlock =>
    ({ type: 'section', id: 's', title: 'S', blocks }) as unknown as JsonBlock;
  const conditionalSection = (...blocks: unknown[]): JsonBlock =>
    ({
      type: 'conditional',
      id: 'c',
      conditions: ['is-admin'],
      display: 'section',
      whenTrue: blocks,
      whenFalse: [],
    }) as unknown as JsonBlock;
  const prose = (content: string) => ({ type: 'markdown', id: 'p', content });

  it('treats a conditional with display section as a section', () => {
    const noop = interactive({ action: 'noop' });
    expect(codes(guide(conditionalSection(noop)))).not.toContain('NOOP_STEP');
    const guideOf = (kind?: GuideKind) =>
      blockHints(guide(conditionalSection(md('Intro'), prose('Click **Save** to continue.'))), undefined, kind).map(
        (h) => h.code
      );
    expect(guideOf()).toContain('PROSE_UI_STEP');
    expect(guideOf('reference')).not.toContain('PROSE_UI_STEP');
  });

  it('skips prose-step and editor hints for a reference guide only', () => {
    const editor = prose('Enter the query:\n\n```promql\nup\n```');
    const hints = (kind?: GuideKind) =>
      blockHints(guide(sectionOf(md('Intro'), editor)), undefined, kind).map((h) => h.code);
    expect(hints('walkthrough')).toContain('EDITOR_CODE_IN_MARKDOWN');
    expect(hints('reference')).not.toContain('EDITOR_CODE_IN_MARKDOWN');
  });

  it('does not ask for verify on a placeholder, and asks for it on a navigate', () => {
    const todo = interactive({ action: 'button', reftarget: '[data-testid="TODO-save"]', content: 'Save it' });
    expect(codes(guide(todo))).not.toContain('MISSING_VERIFY');
    expect(codes(guide(interactive({ action: 'navigate', reftarget: '/dashboards' })))).toContain('MISSING_VERIFY');
    expect(codes(guide(interactive({ action: 'button', reftarget: 'Add panel', content: 'Add it' })))).not.toContain(
      'MISSING_VERIFY'
    );
  });

  it('does not ask for verify on an external navigate, but does on an uppercase-scheme or protocol-relative one', () => {
    const verify = (reftarget: string) => codes(guide(interactive({ action: 'navigate', reftarget })));
    expect(verify('https://grafana.com/docs')).not.toContain('MISSING_VERIFY');
    expect(verify('HTTPS://grafana.com/docs')).toContain('MISSING_VERIFY');
    expect(verify('//grafana.com/docs')).toContain('MISSING_VERIFY');
  });

  it('keeps aria-label selectors but flags :contains, :text, placeholder and title', () => {
    expect(codes(guide(interactive({ reftarget: 'button[aria-label="Save"]' })))).not.toContain('TEXT_SELECTOR');
    expect(codes(guide(interactive({ reftarget: 'a:contains("Save")' })))).toContain('TEXT_SELECTOR');
    expect(codes(guide(interactive({ reftarget: 'button:text("Save")' })))).toContain('TEXT_SELECTOR');
    expect(codes(guide(interactive({ reftarget: 'input[placeholder="Save"]' })))).toContain('TEXT_SELECTOR');
  });

  it('does not ask for on-page on a popout', () => {
    expect(codes(guide(interactive({ action: 'popout', requirements: [] })))).not.toContain('MISSING_ON_PAGE');
  });

  it('flags HTML styling in prose but not in a code fence or inline code', () => {
    const html = (content: string) => codes(guide(md(content)));
    expect(html('<div class="x">hi</div>')).toContain('HTML_STYLING');
    expect(html('```html\n<div class="x">hi</div>\n```')).not.toContain('HTML_STYLING');
    expect(html('Use `<span style="color:red">` here.')).not.toContain('HTML_STYLING');
  });

  it('counts steps through conditional branches and assistant children', () => {
    const wrapped = (wrapper: unknown) => guideCodes(guide(sectionOf(md('Lead'), wrapper)));
    const steps = [interactive(), interactive(), interactive()];
    const conditional = { type: 'conditional', id: 'c', conditions: ['is-admin'], whenTrue: steps, whenFalse: [] };
    expect(wrapped(conditional)).not.toContain('SMALL_SECTION');
    expect(wrapped({ type: 'assistant', id: 'a', assistantType: 'block', blocks: steps })).not.toContain(
      'SMALL_SECTION'
    );
    expect(wrapped(interactive())).toContain('SMALL_SECTION');
  });

  it('keeps a TODO lead on a multistep that has no steps yet', () => {
    const empty = {
      type: 'multistep',
      id: 'm',
      content: '**⚠️ TODO: add the selector for x**',
      steps: [],
    } as JsonBlock;
    expect(codes(guide(empty))).not.toContain('PLACEHOLDER_LEAD_ORPHANED');
  });

  it('counts terminal, code-block and challenge blocks as interactive for kind checks', () => {
    const terminal = { type: 'terminal', id: 't', command: 'ls', content: 'Run it' } as unknown as JsonBlock;
    expect(guideCodes(guide(terminal), 'walkthrough')).not.toContain('WALKTHROUGH_NO_INTERACTIVE');
    expect(guideCodes(guide(terminal), 'reference')).toContain('REFERENCE_HAS_INTERACTIVE');
  });

  it('stays fast on a very long block', () => {
    const start = Date.now();
    const long = '\n'.repeat(100_000);
    blockHints(
      guide(
        sectionOf(
          md('Intro'),
          prose(`${long}\n\`\`\`js\nx\n\`\`\``),
          prose('enter '.repeat(15_000)),
          md('<a '.repeat(30_000))
        )
      )
    );
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
