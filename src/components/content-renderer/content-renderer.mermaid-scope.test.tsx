import React from 'react';
import { act, render, screen } from '@testing-library/react';

import type { RawContent } from '../../types/content.types';
import { ContentRenderer } from './content-renderer';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import { LEARN_MERMAID_FIXTURE, readLearnFixture } from '../../test-utils/learn-presentation-fixtures';

// No test in this file opens a Learn page, so the Mermaid module must never be evaluated here.
// A module factory runs on first import, which is the moment the lazy chunk would be fetched in the browser.

const mockMermaidModuleLoaded = jest.fn();

jest.mock('mermaid', () => {
  mockMermaidModuleLoaded();
  return { __esModule: true, default: { initialize: jest.fn(), render: jest.fn() } };
});

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

const html = readLearnFixture(LEARN_MERMAID_FIXTURE);
const publishedSource = new DOMParser()
  .parseFromString(html, 'text/html')
  .querySelector('pre.language-mermaid')!
  .textContent!.trim();

const page = (url: string, type: RawContent['type'] = 'single-doc'): RawContent => ({
  content: html,
  type,
  url,
  lastFetched: '2026-12-01T00:00:00.000Z',
  metadata: { title: 'Understand whose permissions a run uses' },
});

afterAll(() => {
  expect(mockMermaidModuleLoaded).not.toHaveBeenCalled();
});

describe.each([
  ['ordinary published docs', page('https://grafana.com/docs/grafana/latest/alerting/fundamentals/')],
  ['a legacy learning path', page('https://grafana.com/docs/learning-paths/linux-server-integration/business-value/')],
  [
    'a look-alike Learn host',
    page('https://grafana.com.evil.example/docs/learning-hub/intro-to-assistant-automations/'),
  ],
])('a Mermaid block on %s', (_name, content) => {
  it('renders the regular code block with its copy control and never loads Mermaid', async () => {
    const { container } = render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);
    await act(async () => {
      await Promise.resolve();
    });

    const code = container.querySelector('.code-block pre.code-block-pre > code.language-mermaid');
    expect(code?.textContent).toBe(publishedSource);
    expect(container.querySelector('.code-block-language')?.textContent).toBe('mermaid');
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
    expect(container.querySelector('figure.mermaid-diagram')).toBeNull();
    expect(mockMermaidModuleLoaded).not.toHaveBeenCalled();
  });
});
