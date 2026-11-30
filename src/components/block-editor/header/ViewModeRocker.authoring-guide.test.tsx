import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import content from '../../../bundled-interactives/create-your-first-guide/content.json';
import { GuidedHandler } from '../../../interactive-engine/action-handlers/guided-handler';
import { ViewModeRocker } from './ViewModeRocker';

type GuidedStep = { action: string; reftarget: string; targetstate?: string };

it.each(['labeled', 'icon-only'])('the lesson selects the visible %s Preview control', async (layout) => {
  const onSetViewMode = jest.fn();
  const { container } = render(<ViewModeRocker viewMode="edit" onSetViewMode={onSetViewMode} />);
  const groups = container.querySelectorAll<HTMLElement>('[role="radiogroup"]');
  groups.forEach((group) => (group.style.display = 'flex'));
  groups[layout === 'labeled' ? 1 : 0]!.style.display = 'none';
  const section = content.blocks.find((block) => block.type === 'section' && block.id === 'try-the-guide');
  const guided = section?.blocks?.find((block) => block.type === 'guided' && block.id === 'preview-your-guide');
  const step = guided?.steps?.[1] as GuidedStep;
  const handler = new GuidedHandler(null as never, null as never, async () => {});
  const target = await handler['findTargetElement'](step.reftarget, step.action as 'button');
  expect(target).toBe(container.querySelectorAll('input[title="Preview"]')[layout === 'labeled' ? 0 : 1]);
  target.classList.add('interactive-guided-active');
  expect(target).toHaveClass('interactive-guided-active');
  fireEvent.click(target);
  expect(onSetViewMode).toHaveBeenCalledWith('preview');
  expect(step.targetstate).toBe('true');
});
