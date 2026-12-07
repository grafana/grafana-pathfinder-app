import type { ParsedElement } from '../types/content.types';
import { parseHTMLToComponents } from './html-parser';
import { omitLearnCoverTitle } from './learn-presentation';
import { LEARN_COVER_URL, LEARN_STEP_URL, readLearnFixture } from '../test-utils/learn-presentation-fixtures';

// Fixtures are published Grafana Learn `unstyled.html` files; SOURCES.json in the fixture directory names each URL.
// The one synthetic input is the custom callout title, because no published page uses one yet.

function parse(html: string, baseUrl?: string): ParsedElement[] {
  const result = parseHTMLToComponents(html, baseUrl);
  expect(result.isValid).toBe(true);
  return result.data!.elements;
}

function collect(elements: Array<ParsedElement | string>, match: (element: ParsedElement) => boolean): ParsedElement[] {
  return elements.flatMap((element) =>
    typeof element === 'string' ? [] : [...(match(element) ? [element] : []), ...collect(element.children, match)]
  );
}

const callouts = (elements: ParsedElement[]) => collect(elements, (el) => el.props['data-learn-callout'] !== undefined);
const blockquotes = (elements: ParsedElement[]) => collect(elements, (el) => el.type === 'blockquote');
const titleOf = (callout: ParsedElement) => {
  const quote = callout.children[0] as ParsedElement;
  return (quote.children[0] as ParsedElement).children[0];
};

describe('Learn callouts', () => {
  it('renders a Caution and a Note from a published step as typed callouts', () => {
    const found = callouts(parse(readLearnFixture('step-caution-and-note.unstyled.html'), LEARN_STEP_URL));

    expect(found.map((callout) => callout.props['data-learn-callout'])).toEqual(['caution', 'note']);
    expect(found.map((callout) => callout.props.className)).toEqual([
      'admonition admonition-caution',
      'admonition admonition-note',
    ]);
    expect(found.map(titleOf)).toEqual(['Caution', 'Note']);
  });

  it('keeps the body of a callout, including inline links, and drops the label paragraph', () => {
    const [note] = callouts(parse(readLearnFixture('step-caution-and-note.unstyled.html'), LEARN_STEP_URL)).slice(1);
    const quote = note!.children[0] as ParsedElement;
    const body = quote.children.slice(1) as ParsedElement[];

    expect(body).toHaveLength(1);
    expect(collect(body, (el) => el.type === 'a')).toHaveLength(1);
    expect(JSON.stringify(quote.children)).not.toContain('<strong>');
  });

  it.each([
    ['step-warning.unstyled.html', 'warning', 'Warning'],
    ['step-tip.unstyled.html', 'tip', 'Tip'],
  ])('recognizes the %s label as %s', (fixture, type, title) => {
    const [callout] = callouts(parse(readLearnFixture(fixture), LEARN_STEP_URL));

    expect(callout!.props['data-learn-callout']).toBe(type);
    expect(callout!.props.className).toBe(`admonition admonition-${type}`);
    expect(titleOf(callout!)).toBe(title);
  });

  it.each([
    ['a custom title', '<blockquote><p><strong>Before you begin</strong></p><p>Sign in first.</p></blockquote>'],
    ['a localized label', '<blockquote><p><strong>Nota:</strong></p><p>Primero inicie sesión.</p></blockquote>'],
  ])('renders %s as a neutral callout titled with the published label', (_name, html) => {
    const [callout] = callouts(parse(html, LEARN_STEP_URL));

    expect(callout!.props['data-learn-callout']).toBe('custom');
    expect(callout!.props.className).toBe('admonition');
    expect(['Before you begin', 'Nota']).toContain(titleOf(callout!));
  });

  it('leaves prompt examples as ordinary blockquotes', () => {
    const elements = parse(readLearnFixture('step-prompt-quotes.unstyled.html'), LEARN_STEP_URL);

    expect(callouts(elements)).toHaveLength(0);
    expect(blockquotes(elements).length).toBeGreaterThan(1);
  });

  it.each([
    'step-bold-lead-in-tip.unstyled.html',
    'step-bold-lead-in-cost-tip.unstyled.html',
    'step-bold-lead-in-note.unstyled.html',
  ])('does not turn bold introductory prose in %s into a callout', (fixture) => {
    const elements = parse(readLearnFixture(fixture), LEARN_STEP_URL);

    expect(callouts(elements)).toHaveLength(0);
    expect(blockquotes(elements)).toHaveLength(1);
  });

  it('leaves a bold-only blockquote with nothing after the label as a blockquote', () => {
    const elements = parse(readLearnFixture('step-bold-only-no-body.unstyled.html'), LEARN_STEP_URL);

    expect(callouts(elements)).toHaveLength(0);
    expect(blockquotes(elements)).toHaveLength(1);
  });

  it.each([
    [
      'a sentence in bold',
      '<blockquote><p><strong>This setting applies to every region.</strong></p><p>Details.</p></blockquote>',
    ],
    ['a long label', `<blockquote><p><strong>${'Label '.repeat(9)}</strong></p><p>Body</p></blockquote>`],
    ['a label with markup inside', '<blockquote><p><strong>Note <em>this</em></strong></p><p>Body</p></blockquote>'],
    ['stray text beside the label', '<blockquote>Quoted<p><strong>Note</strong></p><p>Body</p></blockquote>'],
    ['a list as the first child', '<blockquote><ul><li><strong>Note</strong></li></ul><p>Body</p></blockquote>'],
    ['an empty bold label', '<blockquote><p><strong> </strong></p><p>Body</p></blockquote>'],
  ])('keeps %s as a plain blockquote', (_name, html) => {
    const elements = parse(html, LEARN_STEP_URL);

    expect(callouts(elements)).toHaveLength(0);
    expect(blockquotes(elements)).toHaveLength(1);
  });

  it('only adapts Learn pages: the same markup elsewhere is untouched', () => {
    const html = readLearnFixture('step-caution-and-note.unstyled.html');

    for (const baseUrl of [
      undefined,
      'https://grafana.com/docs/grafana/latest/dashboards/',
      'https://example.com/docs/learning-hub/x/',
    ]) {
      const elements = parse(html, baseUrl);
      expect(callouts(elements)).toHaveLength(0);
      expect(blockquotes(elements)).toHaveLength(2);
    }
  });
});

describe('Learn cover metadata', () => {
  const metaRows = (elements: ParsedElement[]) => collect(elements, (el) => el.type === 'dl');

  it.each([
    ['cover-duration-only.unstyled.html', ['Duration', '25 min']],
    ['cover-duration-and-level.unstyled.html', ['Duration', '19 min', 'Level', 'Beginner']],
  ])('marks the published dl in %s for compact styling and keeps its terms', (fixture, expected) => {
    const [dl, ...others] = metaRows(parse(readLearnFixture(fixture), LEARN_COVER_URL));

    expect(others).toHaveLength(0);
    expect(dl!.props.className).toBe('learn-cover-meta');
    expect(collect(dl!.children, (el) => el.type === 'dt' || el.type === 'dd').map((el) => el.children[0])).toEqual(
      expected
    );
  });

  it('leaves a dl alone on a Learn step and outside Learn', () => {
    const html = '<dl><dt>Duration</dt><dd>5 min</dd></dl>';

    for (const baseUrl of [LEARN_STEP_URL, 'https://grafana.com/docs/learning-paths/x/', undefined]) {
      expect(metaRows(parse(html, baseUrl))[0]!.props.className).toBeUndefined();
    }
  });

  it('renders a cover with no metadata as readable content', () => {
    const elements = parse('<article><h1>Title</h1><p>Intro</p></article>', LEARN_COVER_URL);

    expect(metaRows(elements)).toHaveLength(0);
    expect(collect(elements, (el) => el.type === 'p')).toHaveLength(1);
  });

  it('keeps an existing class on the dl', () => {
    const [dl] = metaRows(parse('<dl class="facts"><dt>Level</dt><dd>Beginner</dd></dl>', LEARN_COVER_URL));

    expect(dl!.props.className).toBe('facts learn-cover-meta');
  });
});

describe('omitLearnCoverTitle', () => {
  const cover = () => parse(readLearnFixture('cover-duration-and-level.unstyled.html'), LEARN_COVER_URL);
  const headings = (elements: ParsedElement[]) => collect(elements, (el) => el.type === 'h1');

  it('removes the cover heading and keeps the description and metadata', () => {
    const before = cover();
    const after = omitLearnCoverTitle(before, 'https://grafana.com/docs/learning-hub/which-grafana/');

    expect(headings(before)).toHaveLength(1);
    expect(headings(after)).toHaveLength(0);
    expect(collect(after, (el) => el.type === 'p')).toHaveLength(1);
    expect(collect(after, (el) => el.type === 'dl')).toHaveLength(1);
    expect(headings(before)).toHaveLength(1);
  });

  it.each([
    ['a Learn step', LEARN_STEP_URL],
    ['the Learn home', 'https://grafana.com/docs/learning-hub/'],
    ['a legacy journey', 'https://grafana.com/docs/learning-paths/linux-server-integration/'],
    ['no URL', undefined],
  ])('keeps the heading on %s', (_name, baseUrl) => {
    expect(headings(omitLearnCoverTitle(cover(), baseUrl))).toHaveLength(1);
  });

  it('is a no-op when there is no heading', () => {
    const elements = parse('<p>Only text</p>', LEARN_COVER_URL);

    expect(omitLearnCoverTitle(elements, LEARN_COVER_URL)).toEqual(elements);
  });
});
