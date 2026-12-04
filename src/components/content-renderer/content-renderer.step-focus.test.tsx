import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { ContentRenderer } from './content-renderer';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import { __resetStepHeadingFocusForTests, requestStepHeadingFocus } from '../../lib/step-focus';
import type { RawContent } from '../../types/content.types';

function step(heading: string, url = 'backend-guide:step'): RawContent {
  return {
    content: JSON.stringify({
      id: 'step',
      title: 'Step',
      blocks: [{ type: 'markdown', content: `# ${heading}\n\nBody` }],
    }),
    type: 'interactive',
    url,
    lastFetched: '',
    metadata: { title: 'Step' },
  };
}

afterEach(() => __resetStepHeadingFocusForTests());

it('puts keyboard focus on the new step’s heading when a Next or Previous asked for it', async () => {
  requestStepHeadingFocus({ tabId: 'tab', url: 'backend-guide:step' });
  render(
    <ContentRenderer completion={UNTRACKED_COMPLETION} content={step('Journey overview')} milestoneScrollReader="tab" />
  );

  const heading = await screen.findByRole('heading', { name: 'Journey overview' });

  await waitFor(() => expect(heading).toHaveFocus());
});

it('leaves focus where it was for a load that no navigation asked for', async () => {
  render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={step('Journey overview')} />);

  const heading = await screen.findByRole('heading', { name: 'Journey overview' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(heading).not.toHaveFocus();
  expect(document.body).toHaveFocus();
});

it('leaves an unrelated reader’s content alone while a navigation waits for its own step', async () => {
  requestStepHeadingFocus({
    tabId: 'tab',
    url: 'https://grafana.com/docs/learning-hub/basic-alerting/01-intro/02-step/',
  });
  render(
    <ContentRenderer completion={UNTRACKED_COMPLETION} content={step('Some other guide', 'backend-guide:other')} />
  );

  const heading = await screen.findByRole('heading', { name: 'Some other guide' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(heading).not.toHaveFocus();
});

it('gives the heading focus to the reader the navigation was made for when another reader shows the same step first', async () => {
  requestStepHeadingFocus({ tabId: 'tab', url: 'backend-guide:step' });
  render(
    <>
      <ContentRenderer
        completion={UNTRACKED_COMPLETION}
        content={step('Other reader', 'backend-guide:step')}
        milestoneScrollReader="another-tab"
      />
      <ContentRenderer
        completion={UNTRACKED_COMPLETION}
        content={step('Navigated reader', 'backend-guide:step')}
        milestoneScrollReader="tab"
      />
    </>
  );

  const navigated = await screen.findByRole('heading', { name: 'Navigated reader' });

  await waitFor(() => expect(navigated).toHaveFocus());
  expect(screen.getByRole('heading', { name: 'Other reader' })).not.toHaveFocus();
});
