import type { ParsedElement } from '../types/content.types';
import { parseHTMLToComponents } from './html-parser';
import {
  LEARN_HOME_URL,
  LEARN_MERMAID_FIXTURE,
  LEARN_MERMAID_STEP_URL,
  readLearnFixture,
} from '../test-utils/learn-presentation-fixtures';

// The fixture is the published Learn step that carries a Mermaid block (SOURCES.json in the fixture directory).

const html = readLearnFixture(LEARN_MERMAID_FIXTURE);
const publishedSource = new DOMParser()
  .parseFromString(html, 'text/html')
  .querySelector('pre.language-mermaid')!
  .textContent!.trim();

function parse(input: string, baseUrl?: string): ParsedElement[] {
  const result = parseHTMLToComponents(input, baseUrl);
  expect(result.isValid).toBe(true);
  return result.data!.elements;
}

function collect(elements: Array<ParsedElement | string>, type: string): ParsedElement[] {
  return elements.flatMap((element) =>
    typeof element === 'string' ? [] : [...(element.type === type ? [element] : []), ...collect(element.children, type)]
  );
}

const codeBlock = (code: string, language: string | undefined, inline = false) => ({
  type: 'code-block',
  props: { code, language, showCopy: true, inline },
  children: [],
});

describe('Mermaid blocks on Grafana Learn pages', () => {
  it('turns the published Mermaid block into a diagram element carrying the decoded source', () => {
    const elements = parse(html, LEARN_MERMAID_STEP_URL);
    const [diagram, ...others] = collect(elements, 'mermaid-diagram');

    expect(others).toHaveLength(0);
    expect(diagram!.props).toEqual({ code: publishedSource, sourceUrl: LEARN_MERMAID_STEP_URL });
    expect(diagram!.props.code).toMatch(/^flowchart LR\n/);
    expect(diagram!.props.code).toContain('MP["Their permissions<br/>and Assistant usage"]');
    expect(collect(elements, 'code-block')).toHaveLength(0);
  });

  it('applies on every Learn page kind, including the home', () => {
    const block = `<pre class="language-mermaid">flowchart LR\n  A--&gt;B</pre>`;

    expect(collect(parse(block, LEARN_HOME_URL), 'mermaid-diagram')).toHaveLength(1);
  });

  it('reads the language from a nested code element too', () => {
    const block = `<pre><code class="language-mermaid">flowchart LR\n  A--&gt;B</code></pre>`;

    expect(collect(parse(block, LEARN_MERMAID_STEP_URL), 'mermaid-diagram')[0]!.props.code).toBe(
      'flowchart LR\n  A-->B'
    );
  });

  it.each([
    ['another language', '<pre class="language-yaml">a: b</pre>', codeBlock('a: b', 'yaml')],
    ['a longer language name', '<pre class="language-mermaid-js">x</pre>', codeBlock('x', 'mermaid-js')],
    ['an empty Mermaid block', '<pre class="language-mermaid">   </pre>', codeBlock('', 'mermaid')],
    [
      'a class that only ends in the Mermaid marker',
      '<pre class="x-language-mermaid">x</pre>',
      { type: 'code-block', props: { code: 'x' } },
    ],
    [
      'a code class that only ends in the Mermaid marker',
      '<pre><code class="highlight-language-mermaid">x</code></pre>',
      { type: 'code-block', props: { code: 'x' } },
    ],
    [
      'a partial Mermaid match on pre over an explicit language on code',
      '<pre class="x-language-mermaid"><code class="language-yaml">a: b</code></pre>',
      { type: 'code-block', props: { code: 'a: b' } },
    ],
    [
      'an exact Mermaid class on pre over an explicit language on code',
      '<pre class="language-mermaid"><code class="language-yaml">a: b</code></pre>',
      { type: 'code-block', props: { code: 'a: b' } },
    ],
  ])('keeps %s as a code block', (_name, block, expected) => {
    const [element] = parse(block, LEARN_MERMAID_STEP_URL);

    expect(element).toMatchObject(expected);
  });

  it('accepts the exact Mermaid class among other class tokens', () => {
    const block = `<pre class="highlight language-mermaid"><code class="source">flowchart LR\n  A--&gt;B</code></pre>`;

    expect(collect(parse(block, LEARN_MERMAID_STEP_URL), 'mermaid-diagram')).toHaveLength(1);
  });

  it('leaves inline Mermaid code alone', () => {
    const [paragraph] = parse('<p>Use <code class="language-mermaid">A--&gt;B</code></p>', LEARN_MERMAID_STEP_URL);

    expect(collect([paragraph!], 'code-block')[0]).toMatchObject(codeBlock('A-->B', 'mermaid', true));
  });
});

describe('Mermaid blocks everywhere else', () => {
  it.each([
    ['ordinary published docs', 'https://grafana.com/docs/grafana/latest/alerting/fundamentals/'],
    ['a legacy learning path', 'https://grafana.com/docs/learning-paths/linux-server-integration/'],
    ['a legacy learning journey', 'https://grafana.com/docs/learning-journeys/drilldown-logs/'],
    ['a look-alike host', 'https://grafana.com.evil.example/docs/learning-hub/intro-to-assistant-automations/'],
    ['an interactive guide host', 'https://interactive-learning.grafana.net/guides/example/'],
    ['no base URL', undefined],
  ])('keeps the published block as the code block it is today on %s', (_name, baseUrl) => {
    const elements = parse(html, baseUrl);

    expect(collect(elements, 'mermaid-diagram')).toHaveLength(0);
    const blocks = collect(elements, 'code-block');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject(codeBlock(publishedSource, 'mermaid'));
    expect(Object.keys(blocks[0]!.props).sort()).toEqual(['code', 'inline', 'language', 'showCopy']);
  });
});
