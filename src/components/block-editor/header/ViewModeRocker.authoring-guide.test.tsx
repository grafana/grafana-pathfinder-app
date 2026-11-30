import React, { useState } from 'react';
import { fireEvent, render } from '@testing-library/react';
import content from '../../../bundled-interactives/create-your-first-guide/content.json';
import { GuidedHandler } from '../../../interactive-engine/action-handlers/guided-handler';
import { ViewModeRocker } from './ViewModeRocker';
import type { ViewMode } from '../types';

type GuidedStep = { action: string; reftarget: string; targetstate?: string };

function EditorModes() {
  const [viewMode, setViewMode] = useState<ViewMode>('edit');
  return <ViewModeRocker viewMode={viewMode} onSetViewMode={setViewMode} />;
}

it.each(['labeled', 'icon-only'])(
  'the lesson selects the visible %s Preview control without a title',
  async (layout) => {
    const { container } = render(<EditorModes />);
    const groups = container.querySelectorAll<HTMLElement>('[role="radiogroup"]');
    groups.forEach((group) => (group.style.display = 'flex'));
    groups[layout === 'labeled' ? 1 : 0]!.style.display = 'none';
    container.querySelectorAll('input[title]').forEach((input) => input.removeAttribute('title'));
    const section = content.blocks.find((block) => block.type === 'section' && block.id === 'try-the-guide');
    const guided = section?.blocks?.find((block) => block.type === 'guided' && block.id === 'preview-your-guide');
    const step = guided?.steps?.[1] as GuidedStep;
    const handler = new GuidedHandler(null as never, null as never, async () => {});
    const target = await handler['findTargetElement'](step.reftarget, step.action as 'button');
    expect(target).toBe(
      groups[layout === 'labeled' ? 0 : 1]!.querySelector(
        'input[data-testid="data-testid radio-button-option preview"]'
      )
    );
    fireEvent.click(target);
    expect(target).toBeChecked();
    expect(step.targetstate).toBe('true');
  }
);
