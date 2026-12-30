import React from 'react';
import { render, screen } from '@testing-library/react';

import { testIds } from '../../constants/testIds';
import { FeedbackButton } from './FeedbackButton';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));

const trigger = () => screen.getByRole('button', { name: 'Give feedback about this plugin' });

describe('FeedbackButton on the real shared Button', () => {
  it('renders the icon and the label as separate children, so the button keeps them apart', () => {
    render(<FeedbackButton />);
    const button = trigger();

    expect(button.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(button.textContent).toContain('Give feedback');
    expect(button.firstElementChild?.textContent ?? '').toBe('');
  });

  it('keeps the accessible name, title and test id on the rendered button', () => {
    render(<FeedbackButton />);
    const button = trigger();

    expect(button).toHaveAttribute('title', 'Give feedback about this plugin');
    expect(button).toHaveAttribute('data-testid', testIds.feedbackButton.trigger);
  });
});
