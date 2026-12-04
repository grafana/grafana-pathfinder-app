import React from 'react';
import { render, screen } from '@testing-library/react';
import type { RawContent } from '../../types/content.types';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import { AssistantCustomizable, AssistantBlockWrapper } from '../../integrations/assistant-integration';
import { ContentRenderer } from './content-renderer';

jest.mock('@grafana/i18n', () => ({ t: (_key: string, fallback: string) => fallback }));
jest.mock('../../integrations/assistant-integration', () => ({
  ...jest.requireActual('../../integrations/assistant-integration'),
  AssistantCustomizable: jest.fn(({ defaultValue }: { defaultValue: string }) => <span>{defaultValue}</span>),
  AssistantBlockWrapper: jest.fn(({ children }: { children: React.ReactNode }) => <>{children}</>),
}));

beforeEach(() => {
  jest.clearAllMocks();
});

it.each([
  ['inline HTML', '<p><assistant>Original query</assistant></p>', AssistantCustomizable],
  ['block HTML', '<assistant><pre>Original query</pre></assistant>', AssistantCustomizable],
  [
    'JSON block',
    JSON.stringify({
      id: 'guide',
      title: 'Guide',
      blocks: [{ type: 'markdown', content: 'Original query', assistantEnabled: true }],
    }),
    AssistantBlockWrapper,
  ],
])('renders %s without mounting an Assistant for private guides', (_name, body, assistant) => {
  const content: RawContent = {
    content: body,
    type: 'single-doc',
    url: 'private-cdn:builders-observability-foundations',
    lastFetched: '2026-11-30T00:00:00Z',
    metadata: { title: 'Guide' },
  };
  const { rerender } = render(<ContentRenderer content={content} completion={UNTRACKED_COMPLETION} />);
  expect(screen.getByText('Original query')).toBeInTheDocument();
  expect(AssistantCustomizable).not.toHaveBeenCalled();
  expect(AssistantBlockWrapper).not.toHaveBeenCalled();

  rerender(<ContentRenderer content={{ ...content, url: 'bundled:guide' }} completion={UNTRACKED_COMPLETION} />);
  expect(assistant).toHaveBeenCalled();
});
