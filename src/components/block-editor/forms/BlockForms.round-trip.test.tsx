import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import type { BlockFormProps, JsonBlock } from '../types';
import { BranchBlocksEditor } from './BranchBlocksEditor';
import { CodeBlockForm } from './CodeBlockForm';
import { CollapsibleBlockForm } from './CollapsibleBlockForm';
import { ConditionalBlockForm } from './ConditionalBlockForm';
import { GrotGuideBlockForm } from './GrotGuideBlockForm';
import { GuidedBlockForm } from './GuidedBlockForm';
import { HtmlBlockForm } from './HtmlBlockForm';
import { ImageBlockForm } from './ImageBlockForm';
import { InputBlockForm } from './InputBlockForm';
import { InteractiveBlockForm } from './InteractiveBlockForm';
import { MarkdownBlockForm } from './MarkdownBlockForm';
import { MultistepBlockForm } from './MultistepBlockForm';
import { QuizBlockForm } from './QuizBlockForm';
import { SectionBlockForm } from './SectionBlockForm';
import { SnippetRefBlockForm } from './SnippetRefBlockForm';
import { TerminalBlockForm } from './TerminalBlockForm';
import { TerminalConnectBlockForm } from './TerminalConnectBlockForm';
import { VideoBlockForm } from './VideoBlockForm';
import { useCodaOptions, useCodaTemplateOptions } from './useCodaOptions';

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: jest.fn(),
}));

jest.mock('./useCodaOptions', () => ({
  useCodaOptions: jest.fn(),
  useCodaTemplateOptions: jest.fn(),
}));

// Grafana's Combobox sizes its options through a <canvas> 2d context, which
// jsdom does not provide. Same local stub as TerminalConnectBlockForm.test.tsx.
beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = jest.fn(() => ({
    measureText: () => ({ width: 0 }),
    font: '',
  })) as unknown as HTMLCanvasElement['getContext'];
});

beforeEach(() => {
  (useCodaOptions as jest.Mock).mockReturnValue({ options: [], isLoading: false, unavailable: false });
  (useCodaTemplateOptions as jest.Mock).mockReturnValue({ options: [], isLoading: false });
});

const authorNote = 'Check the wording with docs';

interface RoundTripCase {
  name: string;
  Form: React.ComponentType<BlockFormProps>;
  block: JsonBlock;
  submitLabel?: string;
}

const cases: RoundTripCase[] = [
  {
    name: 'interactive (validateInput)',
    Form: InteractiveBlockForm,
    block: {
      type: 'interactive',
      id: 'fill-name',
      action: 'formfill',
      reftarget: 'input[name="title"]',
      targetvalue: 'My dashboard',
      content: 'Name the dashboard',
      validateInput: true,
      authorNote,
    },
  },
  {
    name: 'multistep',
    Form: MultistepBlockForm,
    block: {
      type: 'multistep',
      id: 'open-menu',
      content: 'Open the menu',
      steps: [{ action: 'button', reftarget: 'Menu' }],
      authorNote,
    },
  },
  {
    name: 'guided',
    Form: GuidedBlockForm,
    block: {
      type: 'guided',
      id: 'guided-menu',
      content: 'Open the menu yourself',
      steps: [{ action: 'button', reftarget: 'Menu' }],
      authorNote,
    },
  },
  {
    name: 'quiz',
    Form: QuizBlockForm,
    block: {
      type: 'quiz',
      id: 'quiz-1',
      question: 'Which one?',
      choices: [
        { id: 'a', text: 'This one', correct: true },
        { id: 'b', text: 'That one' },
      ],
      authorNote,
    },
  },
  {
    name: 'terminal (objectives)',
    Form: TerminalBlockForm,
    block: {
      type: 'terminal',
      id: 'run-ls',
      command: 'ls',
      content: 'List the files',
      objectives: ['has-files'],
      authorNote,
    },
  },
  {
    name: 'terminal-connect',
    Form: TerminalConnectBlockForm,
    block: {
      type: 'terminal-connect',
      id: 'connect',
      content: 'Connect to the VM',
      authorNote,
    },
  },
  {
    name: 'code-block (objectives)',
    Form: CodeBlockForm,
    block: {
      type: 'code-block',
      id: 'insert-query',
      code: 'up',
      reftarget: '.monaco-editor',
      language: 'javascript',
      objectives: ['query-written'],
      authorNote,
    },
  },
  {
    name: 'conditional',
    Form: ConditionalBlockForm,
    block: {
      type: 'conditional',
      id: 'if-admin',
      conditions: ['is-admin'],
      whenTrue: [],
      whenFalse: [],
      authorNote,
    },
  },
  {
    name: 'markdown',
    Form: MarkdownBlockForm,
    block: { type: 'markdown', id: 'intro', content: 'Hello', authorNote },
  },
  {
    name: 'html',
    Form: HtmlBlockForm,
    block: { type: 'html', id: 'raw', content: '<p>Hello</p>', authorNote },
  },
  {
    name: 'image',
    Form: ImageBlockForm,
    block: { type: 'image', id: 'diagram', src: 'https://grafana.com/a.png', authorNote },
  },
  {
    name: 'video',
    Form: VideoBlockForm,
    block: { type: 'video', id: 'demo', src: 'https://www.youtube.com/embed/abc', provider: 'youtube', authorNote },
  },
  {
    name: 'grot-guide',
    Form: GrotGuideBlockForm,
    block: {
      type: 'grot-guide',
      id: 'pick-path',
      welcome: { title: 'Hello', body: 'Welcome', ctas: [{ text: 'Start', screenId: 'q1' }] },
      screens: [{ type: 'result', id: 'q1', title: 'Done', body: 'All set' }],
      authorNote,
    },
  },
  {
    name: 'section',
    Form: SectionBlockForm,
    block: { type: 'section', id: 'setup', title: 'Setup', blocks: [], autoCollapse: true, authorNote },
  },
  {
    name: 'section (autoCollapse unset)',
    Form: SectionBlockForm,
    block: { type: 'section', id: 'setup', title: 'Setup', blocks: [] },
  },
  {
    name: 'collapsible',
    Form: CollapsibleBlockForm,
    block: { type: 'collapsible', id: 'more', title: 'More', blocks: [], authorNote },
  },
  {
    name: 'input (format)',
    Form: InputBlockForm,
    block: {
      type: 'input',
      id: 'origin',
      prompt: 'Your Grafana URL',
      inputType: 'text',
      format: 'http-origin',
      variableName: 'grafanaUrl',
      authorNote,
    },
  },
  {
    name: 'snippet-ref',
    Form: SnippetRefBlockForm,
    block: { type: 'snippet-ref', id: 'shared-intro', snippetId: 'intro', authorNote },
    submitLabel: 'Update reference',
  },
];

describe('block forms keep the fields they do not show', () => {
  it.each(cases)('$name: an unchanged edit returns the same block', ({ Form, block, submitLabel }) => {
    const onSubmit = jest.fn();
    render(<Form initialData={block} onSubmit={onSubmit} onCancel={jest.fn()} isEditing />);

    fireEvent.click(screen.getByRole('button', { name: submitLabel ?? 'Update block' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toEqual(block);
  });

  it('a field the form owns can still be cleared', () => {
    const onSubmit = jest.fn();
    const block: JsonBlock = {
      type: 'terminal',
      id: 'run-ls',
      command: 'ls',
      content: 'List the files',
      hint: 'Type ls',
      authorNote,
    };
    render(<TerminalBlockForm initialData={block} onSubmit={onSubmit} onCancel={jest.fn()} isEditing />);

    fireEvent.change(screen.getByDisplayValue('Type ls'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update block' }));

    const { hint, ...rest } = block;
    expect(onSubmit.mock.calls[0][0]).toEqual(rest);
  });

  it('does not carry over a stale legacy alias of a field the form owns', () => {
    const onSubmit = jest.fn();
    const block: JsonBlock = {
      type: 'interactive',
      id: 'click-save',
      action: 'button',
      targetAction: 'highlight',
      reftarget: 'Save',
      refTarget: 'Old save',
      content: 'Save it',
      authorNote,
    };
    render(<InteractiveBlockForm initialData={block} onSubmit={onSubmit} onCancel={jest.fn()} isEditing />);

    fireEvent.click(screen.getByRole('button', { name: 'Update block' }));

    const saved = onSubmit.mock.calls[0][0];
    expect(saved).not.toHaveProperty('targetAction');
    expect(saved).not.toHaveProperty('refTarget');
    expect(saved).toMatchObject({ id: 'click-save', action: 'button', reftarget: 'Save', authorNote });
  });

  it('drops validateInput once the value to fill is cleared', () => {
    const onSubmit = jest.fn();
    const block: JsonBlock = {
      type: 'interactive',
      id: 'fill-name',
      action: 'formfill',
      reftarget: 'input[name="title"]',
      targetvalue: 'My dashboard',
      content: 'Name the dashboard',
      validateInput: true,
    };
    render(<InteractiveBlockForm initialData={block} onSubmit={onSubmit} onCancel={jest.fn()} isEditing />);

    fireEvent.change(screen.getByDisplayValue('My dashboard'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update block' }));

    const saved = onSubmit.mock.calls[0][0];
    expect(saved).not.toHaveProperty('validateInput');
    expect(saved).toMatchObject({ id: 'fill-name' });
  });

  it('drops format once the input is no longer text', () => {
    const onSubmit = jest.fn();
    const block: JsonBlock = {
      type: 'input',
      id: 'origin',
      prompt: 'Your Grafana URL',
      inputType: 'text',
      format: 'http-origin',
      variableName: 'grafanaUrl',
    };
    render(<InputBlockForm initialData={block} onSubmit={onSubmit} onCancel={jest.fn()} isEditing />);

    fireEvent.click(screen.getByRole('radio', { name: 'Checkbox' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update block' }));

    const saved = onSubmit.mock.calls[0][0];
    expect(saved).toMatchObject({ id: 'origin', inputType: 'boolean' });
    expect(saved).not.toHaveProperty('format');
  });
});

const branchCases: Array<{ name: string; block: JsonBlock }> = [
  { name: 'markdown', block: { type: 'markdown', id: 'intro', content: 'Hello', assistantEnabled: true, authorNote } },
  {
    name: 'interactive',
    block: {
      type: 'interactive',
      id: 'click-menu',
      action: 'highlight',
      reftarget: 'Menu',
      content: 'Find the menu',
      tooltip: 'Here it is',
      authorNote,
    },
  },
  {
    name: 'image (width, height)',
    block: { type: 'image', id: 'diagram', src: 'https://grafana.com/a.png', width: 640, height: 480, authorNote },
  },
  {
    name: 'video (provider, title, start, end)',
    block: {
      type: 'video',
      id: 'demo',
      src: 'https://www.youtube.com/embed/abc',
      provider: 'youtube',
      title: 'Demo',
      start: 5,
      end: 30,
      authorNote,
    },
  },
  {
    name: 'input (inputType, required, format)',
    block: {
      type: 'input',
      id: 'origin',
      prompt: 'Your Grafana URL',
      inputType: 'text',
      format: 'http-origin',
      required: true,
      variableName: 'grafanaUrl',
      authorNote,
    },
  },
  {
    name: 'input (boolean)',
    block: {
      type: 'input',
      id: 'agree',
      prompt: 'Ready?',
      inputType: 'boolean',
      checkboxLabel: 'I am ready',
      variableName: 'ready',
      authorNote,
    },
  },
  {
    name: 'callout',
    block: { type: 'callout', id: 'callout-1', title: 'Objective', content: 'Learn it', authorNote },
  },
];

describe('the conditional branch inline editor keeps the fields it does not show', () => {
  it.each(branchCases)('$name: an unchanged edit returns the same block', ({ block }) => {
    const onChange = jest.fn();
    render(<BranchBlocksEditor label="When conditions pass" variant="success" blocks={[block]} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onChange).toHaveBeenCalledWith([block]);
  });

  // The inline media forms show only the URL. Settings that belong to the old
  // media (a YouTube provider, an image's size) must not follow a new URL.
  function editSrc(block: JsonBlock, label: string, src: string) {
    const onChange = jest.fn();
    render(<BranchBlocksEditor label="When conditions pass" variant="success" blocks={[block]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    fireEvent.change(screen.getByPlaceholderText(label), { target: { value: src } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    return onChange.mock.calls[0][0][0];
  }

  it.each([
    ['https://vimeo.com/123', 'vimeo'],
    ['https://www.youtube-nocookie.com/embed/abc', 'youtube'],
    ['https://example.com/demo.mp4', undefined],
  ] as const)(
    'video: a new URL (%s) drops the old title, start and end and takes the provider its host names',
    (src, provider) => {
      const video: JsonBlock = {
        type: 'video',
        id: 'demo',
        src: 'https://www.youtube.com/embed/abc',
        provider: 'youtube',
        title: 'Demo',
        start: 5,
        end: 30,
        authorNote,
      };
      expect(editSrc(video, 'https://youtube.com/watch?v=...', src)).toEqual({
        type: 'video',
        id: 'demo',
        src,
        ...(provider && { provider }),
        authorNote,
      });
    }
  );

  it('video: whitespace around the same URL keeps its provider, title, start and end', () => {
    const video: JsonBlock = {
      type: 'video',
      id: 'demo',
      src: 'https://www.youtube-nocookie.com/embed/abc',
      provider: 'youtube',
      title: 'Demo',
      start: 5,
      end: 30,
      authorNote,
    };
    expect(editSrc(video, 'https://youtube.com/watch?v=...', ' https://www.youtube-nocookie.com/embed/abc ')).toEqual({
      ...video,
      src: ' https://www.youtube-nocookie.com/embed/abc ',
    });
  });

  it('image: whitespace around the same URL keeps its width and height', () => {
    const image: JsonBlock = {
      type: 'image',
      id: 'diagram',
      src: 'https://example.com/old.png',
      width: 640,
      height: 480,
      authorNote,
    };
    expect(editSrc(image, 'https://example.com/image.png', 'https://example.com/old.png ')).toEqual({
      ...image,
      src: 'https://example.com/old.png ',
    });
  });

  it('image: a new URL drops the old width and height but keeps the alt text', () => {
    const image: JsonBlock = {
      type: 'image',
      id: 'diagram',
      src: 'https://example.com/old.png',
      alt: 'Architecture',
      width: 640,
      height: 480,
      authorNote,
    };
    expect(editSrc(image, 'https://example.com/image.png', 'https://example.com/new.png')).toEqual({
      type: 'image',
      id: 'diagram',
      src: 'https://example.com/new.png',
      alt: 'Architecture',
      authorNote,
    });
  });
});
