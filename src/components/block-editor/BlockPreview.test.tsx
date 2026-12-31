import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { parseJsonGuide } from '../../docs-retrieval';
import { testIds } from '../../constants/testIds';
import { BlockPreview } from './BlockPreview';
import type { JsonGuide } from './types';

const mockProgressUrls: Array<string | undefined> = [];
jest.mock('../guide-progress', () => ({
  GuideProgressBar: ({ contentUrl }: { contentUrl?: string }) => {
    mockProgressUrls.push(contentUrl);
    return <div data-testid="preview-progress-bar" />;
  },
}));

const mockRenderedCompletions: unknown[] = [];
jest.mock('../content-renderer/content-renderer', () => ({
  ContentRenderer: ({ completion }: { completion: unknown }) => {
    mockRenderedCompletions.push(completion);
    return <div data-testid="preview-content-renderer" />;
  },
}));

const mockPreviewProgress = { hasProgress: false, reset: jest.fn() };
jest.mock('./hooks/useGuidePreviewProgress', () => ({
  useGuidePreviewProgress: () => mockPreviewProgress,
}));

const inlineSnippetRefsInGuideMock = jest.fn();
jest.mock('../../snippet-engine', () => {
  const actual = jest.requireActual('../../snippet-engine');
  return {
    ...actual,
    inlineSnippetRefsInGuide: (...args: unknown[]) => inlineSnippetRefsInGuideMock(...args),
  };
});

const snippetGuide: JsonGuide = {
  id: 'preview-guide',
  title: 'New guide',
  blocks: [{ type: 'snippet-ref', snippetId: 'datasource-picker' }],
};

const resolvedGuide: JsonGuide = {
  id: 'preview-guide',
  title: 'New guide',
  blocks: [{ type: 'markdown', content: 'Select the datasource.' }],
};

describe('BlockPreview snippet handling', () => {
  beforeEach(() => {
    inlineSnippetRefsInGuideMock.mockReset();
    inlineSnippetRefsInGuideMock.mockResolvedValue(resolvedGuide);
  });

  it('does not surface a false unresolved-snippet warning for a valid ref', async () => {
    // Validating the raw guide (no inlining) would emit the warning — the
    // preview must resolve refs first so the author never sees it.
    const raw = parseJsonGuide(snippetGuide);
    expect((raw.warnings || []).some((w) => w.includes('Unresolved snippet reference'))).toBe(true);

    render(<BlockPreview guide={snippetGuide} />);

    await waitFor(() => expect(inlineSnippetRefsInGuideMock).toHaveBeenCalled());

    expect(screen.queryByText(/Unresolved snippet reference/)).not.toBeInTheDocument();
    expect(screen.getByTestId('preview-content-renderer')).toBeInTheDocument();
  });

  it('skips the inlining pass when the guide references no snippets', () => {
    render(<BlockPreview guide={resolvedGuide} />);
    expect(inlineSnippetRefsInGuideMock).not.toHaveBeenCalled();
  });
});

describe('BlockPreview completion', () => {
  it('shows shared progress for the preview guide and follows guide changes', () => {
    mockProgressUrls.length = 0;
    const view = render(<BlockPreview guide={resolvedGuide} />);

    expect(screen.getAllByTestId('preview-progress-bar')).toHaveLength(1);
    expect(mockProgressUrls.at(-1)).toBe('block-editor://preview/preview-guide');

    view.rerender(<BlockPreview guide={{ ...resolvedGuide, id: 'another-guide' }} />);

    expect(screen.getAllByTestId('preview-progress-bar')).toHaveLength(1);
    expect(mockProgressUrls.at(-1)).toBe('block-editor://preview/another-guide');
  });

  it('mounts the renderer untracked, so a preview records nothing', () => {
    mockRenderedCompletions.length = 0;

    render(<BlockPreview guide={resolvedGuide} />);

    expect(mockRenderedCompletions.at(-1)).toEqual({ kind: 'untracked', reason: 'preview' });
  });
});

describe('BlockPreview reset control', () => {
  const renderPreview = (fullGuide = false) => render(<BlockPreview guide={resolvedGuide} fullGuide={fullGuide} />);

  beforeEach(() => {
    mockPreviewProgress.hasProgress = false;
    mockPreviewProgress.reset.mockReset();
  });

  afterEach(() => {
    mockPreviewProgress.hasProgress = false;
  });

  it('renders the shared Button with the existing label, title, test id and submit type', () => {
    mockPreviewProgress.hasProgress = true;
    renderPreview();

    const button = screen.getByRole('button', { name: 'Reset guide' });

    expect(button).toHaveAttribute('type', 'submit');
    expect(button).toHaveAttribute('title', 'Resets all interactive steps');
    expect(button).toHaveAttribute('data-testid', testIds.blockEditor.previewResetButton);
    expect(button).toHaveTextContent('Reset guide');
  });

  it('renders the history icon inside the Button and keeps the label as its only text', () => {
    mockPreviewProgress.hasProgress = true;
    renderPreview();

    const button = screen.getByRole('button', { name: 'Reset guide' });
    const [icon, label] = Array.from(button.children);

    // The icon arrives through Button's icon prop, so Button owns the gap between it and the
    // label. The label is a plain text child, not a second element next to the icon.
    expect(icon).toHaveAttribute('data-testid', 'history-alt');
    expect(button.children).toHaveLength(2);
    expect(label).toHaveTextContent(/^Reset guide$/);
    expect(label.children).toHaveLength(0);
  });

  it('stays hidden when the preview has no progress', () => {
    renderPreview();

    expect(screen.queryByRole('button', { name: 'Reset guide' })).not.toBeInTheDocument();
  });

  it('stays hidden in the full-guide preview, which resets from the editor toolbar', () => {
    mockPreviewProgress.hasProgress = true;
    renderPreview(true);

    expect(screen.queryByRole('button', { name: 'Reset guide' })).not.toBeInTheDocument();
  });

  it('invokes the existing reset callback once per activation', () => {
    mockPreviewProgress.hasProgress = true;
    renderPreview();

    const button = screen.getByRole('button', { name: 'Reset guide' });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(mockPreviewProgress.reset).toHaveBeenCalledTimes(2);
  });
});
