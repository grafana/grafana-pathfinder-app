import React from 'react';
import { render, screen } from '@testing-library/react';

import { useSession } from '../../integrations/workshop';
import { PresenterControls } from './PresenterControls';

jest.mock('../../integrations/workshop', () => ({
  useSession: jest.fn(),
}));

describe('PresenterControls', () => {
  const attendees = [
    { id: '1', name: 'Ada', mode: 'guided', connectionState: 'connected', connectionQuality: 'good' },
    { id: '2', name: 'Grace', mode: 'follow', connectionState: 'connected', connectionQuality: 'good' },
  ];

  const mockActiveSession = (sessionAttendees: Array<Record<string, string>>) => {
    (useSession as jest.Mock).mockReturnValue({
      createSession: jest.fn(),
      endSession: jest.fn(),
      sessionInfo: {
        config: { name: 'Workshop', tutorialUrl: 'https://example.com/tutorial', defaultMode: 'guided' },
        joinCode: 'ABC123',
        joinUrl: 'https://example.com/join/ABC123',
      },
      attendees: sessionAttendees,
    });
  };

  it('shows the attendee count for an active session', () => {
    mockActiveSession(attendees);

    render(<PresenterControls tutorialUrl="https://example.com/tutorial" />);

    expect(screen.getByRole('heading', { name: 'Attendees' })).toBeInTheDocument();
    const count = screen.getByText('2');
    expect(count).toBeInTheDocument();
    expect(count).not.toHaveAttribute('tabindex');
    count.focus();
    expect(count).not.toHaveFocus();
    expect(count).not.toHaveAttribute('role', 'status');
    expect(count).not.toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows zero when no attendees have joined', () => {
    mockActiveSession([]);

    render(<PresenterControls tutorialUrl="https://example.com/tutorial" />);

    expect(screen.getByRole('heading', { name: 'Attendees' })).toBeInTheDocument();
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  it('updates the attendee count when the attendee list changes', () => {
    mockActiveSession(attendees);

    const { rerender } = render(<PresenterControls tutorialUrl="https://example.com/tutorial" />);

    expect(screen.getByText('2')).toBeInTheDocument();

    mockActiveSession([
      ...attendees,
      { id: '3', name: 'Katherine', mode: 'guided', connectionState: 'connected', connectionQuality: 'good' },
    ]);
    rerender(<PresenterControls tutorialUrl="https://example.com/tutorial" />);

    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.queryByText('2')).not.toBeInTheDocument();
  });
});
