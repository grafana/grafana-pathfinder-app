import { convertMarkdownToBlocks } from './markdown-import';

const kinds = (markdown: string) => convertMarkdownToBlocks(markdown).issues.map((issue) => issue.kind);

describe('convertMarkdownToBlocks', () => {
  it('imports ordinary CommonMark as one block with no issues', () => {
    const markdown =
      'Some **bold** text and a [link](https://grafana.com).\n\n- one\n- two\n\n```js\nconst a = 1;\n```';

    expect(convertMarkdownToBlocks(markdown)).toEqual({
      blocks: [{ type: 'markdown', content: markdown }],
      issues: [],
    });
  });

  it('starts a new block at each heading and keeps the source text', () => {
    const markdown = 'Intro paragraph.\n\n# First\n\nBody one.\n\n## Second\n\n> quoted\n\n### Third';

    expect(convertMarkdownToBlocks(markdown).blocks.map((block) => block.content)).toEqual([
      'Intro paragraph.',
      '# First\n\nBody one.',
      '## Second\n\n> quoted',
      '### Third',
    ]);
  });

  it('normalizes Windows line endings', () => {
    expect(convertMarkdownToBlocks('# A\r\n\r\ntext\r\n# B\r\n').blocks.map((block) => block.content)).toEqual([
      '# A\n\ntext',
      '# B',
    ]);
  });

  it('returns no blocks for blank input', () => {
    expect(convertMarkdownToBlocks('  \n\n  ')).toEqual({ blocks: [], issues: [] });
  });

  it('drops YAML and TOML front matter and reports it', () => {
    for (const fence of ['---', '+++']) {
      const result = convertMarkdownToBlocks(`${fence}\ntitle: Docker\n${fence}\n# Heading\n\nText`);
      expect(result.blocks).toEqual([{ type: 'markdown', content: '# Heading\n\nText' }]);
      expect(result.issues.map((issue) => issue.kind)).toEqual(['frontmatter']);
    }
  });

  it.each([
    ['a comment first', '---\n# Hugo page settings\ntitle: Docker\n---\n'],
    ['a blank line first', '---\n\ntitle: Docker\n---\n'],
    ['quoted and spaced keys', '---\n"page title": Docker\nmenu title: Docker\n---\n'],
    ['nested YAML and lists', '---\nmenu:\n  main:\n    weight: 2\naliases:\n- /old/\n---\n'],
    ['TOML tables', '+++\n# settings\n[menu.main]\nweight = 2\n+++\n'],
  ])('drops front matter that starts with %s', (_label, frontMatter) => {
    const result = convertMarkdownToBlocks(`${frontMatter}# Heading\n\nText`);
    expect(result.blocks).toEqual([{ type: 'markdown', content: '# Heading\n\nText' }]);
    expect(result.issues.map((issue) => issue.kind)).toEqual(['frontmatter']);
  });

  it('keeps a heading between two thematic breaks', () => {
    const result = convertMarkdownToBlocks('---\n# Title\n---\n\nText');
    expect(result.issues).toEqual([]);
    expect(result.blocks.map((block) => block.content).join('\n')).toContain('# Title');
  });

  it('does not treat a leading thematic break as front matter', () => {
    expect(convertMarkdownToBlocks('---\n\nText').issues).toEqual([]);
  });

  it('keeps a section between two thematic breaks', () => {
    const result = convertMarkdownToBlocks('---\nIntro text\n---\n\nMore');
    expect(result.issues).toEqual([]);
    expect(result.blocks.map((block) => block.content).join('\n')).toContain('Intro text');
  });

  it('keeps the indent of an indented code block at the start of a block', () => {
    expect(convertMarkdownToBlocks('\n\n    code line\n\nText').blocks).toEqual([
      { type: 'markdown', content: '    code line\n\nText' },
    ]);
  });

  it('reports block and inline HTML', () => {
    expect(kinds('<div class="x">hi</div>')).toEqual(['html']);
    expect(kinds('Press <kbd>Enter</kbd> now.')).toEqual(['html']);
  });

  it('reports GFM tables, task lists, images, shortcodes and footnotes', () => {
    expect(kinds('| a | b |\n| - | - |\n| 1 | 2 |')).toEqual(['table']);
    expect(kinds('- [ ] todo\n- [x] done')).toEqual(['task-list']);
    expect(kinds('![alt](https://example.com/a.png)')).toEqual(['image']);
    expect(kinds('{{< admonition type="note" >}}\nHi\n{{< /admonition >}}')).toEqual(['shortcode']);
    expect(kinds('A claim.[^1]\n\n[^1]: Source')).toEqual(['footnote']);
  });

  it('finds issues nested inside lists, quotes and table cells', () => {
    expect(kinds('> - ![x](a.png)')).toEqual(['image']);
    expect(kinds('| a |\n| - |\n| <b>x</b> |')).toEqual(['html', 'table']);
  });

  it('reports reference-style links only when the import splits into several blocks', () => {
    const single = 'See [docs][d].\n\n[d]: https://grafana.com/docs';
    expect(kinds(single)).toEqual([]);
    expect(kinds(`# One\n\n${single}\n\n# Two\n\nMore [docs][d].`)).toEqual(['reference-links']);
  });

  it('lists each issue once in a stable order with a message', () => {
    const result = convertMarkdownToBlocks('<p>a</p>\n\n![x](y.png)\n\n<p>b</p>\n\n![z](w.png)');
    expect(result.issues.map((issue) => issue.kind)).toEqual(['html', 'image']);
    expect(result.issues.every((issue) => issue.message.length > 0)).toBe(true);
  });
});
