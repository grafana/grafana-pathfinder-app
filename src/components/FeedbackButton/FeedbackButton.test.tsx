/**
 * The wrapper owns analytics and navigation; the visual control is Grafana's
 * shared Button (#2444). These tests pin the wrapper's contract: the props it
 * forwards, the analytics payload, and the 100ms gap before the form opens.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { AnalyticsContentType, reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { testIds } from '../../constants/testIds';
import { FeedbackButton } from './FeedbackButton';

const mockButtonProps: Array<Record<string, unknown>> = [];

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & Record<string, unknown>) => {
    mockButtonProps.push(props);
    return (
      <button
        className={props.className as string}
        onClick={props.onClick as React.MouseEventHandler<HTMLButtonElement>}
        type={props.type as 'submit'}
        aria-label={props['aria-label'] as string}
        title={props.title as string}
        data-testid={props['data-testid'] as string}
      >
        {children}
      </button>
    );
  },
}));

const report = jest.mocked(reportAppInteraction);

const FORMS_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSdBvntoRShjQKEOOnRn4_3AWXomKYq03IBwoEaexlwcyjFe5Q/viewform?usp=header';

const trigger = () => screen.getByRole('button', { name: 'Give feedback about this plugin' });

beforeEach(() => {
  jest.clearAllMocks();
  mockButtonProps.length = 0;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the shared Button it renders', () => {
  it('uses a small primary button by default and keeps the raw button semantics', () => {
    render(<FeedbackButton />);

    expect(mockButtonProps).toHaveLength(1);
    expect(mockButtonProps[0]).toMatchObject({ size: 'sm', variant: 'primary', type: 'submit' });
    expect(trigger()).toHaveAttribute('title', 'Give feedback about this plugin');
    expect(trigger()).toHaveAttribute('data-testid', testIds.feedbackButton.trigger);
  });

  it('uses the secondary variant when asked', () => {
    render(<FeedbackButton variant="secondary" />);

    expect(mockButtonProps[0]).toMatchObject({ size: 'sm', variant: 'secondary' });
  });

  it('forwards the caller className and adds the primary-only layout class only to primary', () => {
    render(<FeedbackButton className="caller-class" />);
    const primaryClassName = String(mockButtonProps[0]?.className ?? '');

    expect(primaryClassName).toContain('caller-class');
    expect(primaryClassName.trim().split(/\s+/)).toHaveLength(2);

    mockButtonProps.length = 0;
    render(<FeedbackButton className="caller-class" variant="secondary" />);

    const secondaryClassName = String(mockButtonProps[0]?.className ?? '');
    expect(secondaryClassName).toContain('caller-class');
    expect(secondaryClassName).toBe(' caller-class');
  });

  it('keeps the SVG icon and the translated label as the button content', () => {
    render(<FeedbackButton />);

    expect(trigger().querySelector('svg')).not.toBeNull();
    expect(trigger()).toHaveTextContent('Give feedback');
  });
});

describe('the analytics payload', () => {
  it('reports the default fields when the caller passes none', () => {
    render(<FeedbackButton />);

    act(() => trigger().click());

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(UserInteraction.GeneralPluginFeedbackButton, {
      interaction_location: 'feedback_button',
      panel_type: 'combined_learning_journey',
    });
  });

  it('carries the caller content and location when they are set', () => {
    render(
      <FeedbackButton
        contentUrl="https://grafana.com/docs/a/"
        contentType={AnalyticsContentType.Docs}
        interactionLocation="my_learning_tab_feedback"
      />
    );

    act(() => trigger().click());

    expect(report).toHaveBeenCalledWith(UserInteraction.GeneralPluginFeedbackButton, {
      interaction_location: 'my_learning_tab_feedback',
      panel_type: 'combined_learning_journey',
      content_url: 'https://grafana.com/docs/a/',
      content_type: 'docs',
    });
  });
});

describe('the 100ms gap before the form opens', () => {
  it('opens nothing before 100ms and the exact form at 100ms, after analytics', () => {
    jest.useFakeTimers();
    const order: string[] = [];
    report.mockImplementation(() => {
      order.push('analytics');
    });
    const open = jest.spyOn(window, 'open').mockImplementation(() => {
      order.push('open');
      return null;
    });

    render(<FeedbackButton />);
    fireEvent.click(trigger());

    expect(order).toEqual(['analytics']);
    expect(open).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(99);
    });
    expect(open).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(FORMS_URL, '_blank', 'noopener,noreferrer');
    expect(order).toEqual(['analytics', 'open']);
  });
});
