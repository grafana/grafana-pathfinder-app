import React from 'react';
import { render, screen } from '@testing-library/react';

import { useSession } from '../../integrations/workshop';
import { PresenterControls } from './PresenterControls';

jest.mock('../../integrations/workshop', () => ({
  useSession: jest.fn(),
}));

describe('PresenterControls', () => {
  it('shows the attendee count for an active session', () => {
    (useSession as jest.Mock).mockReturnValue({
      createSession: jest.fn(),
      endSession: jest.fn(),
      sessionInfo: {
        config: { name: 'Workshop', tutorialUrl: 'https://example.com/tutorial', defaultMode: 'guided' },
        joinCode: 'ABC123',
        joinUrl: 'https://example.com/join/ABC123',
      },
      attendees: [
        { id: '1', name: 'Ada', mode: 'guided', connectionState: 'connected', connectionQuality: 'good' },
        { id: '2', name: 'Grace', mode: 'follow', connectionState: 'connected', connectionQuality: 'good' },
      ],
    });

    render(<PresenterControls tutorialUrl="https://example.com/tutorial" />);

    expect(screen.getByRole('heading', { name: 'Attendees' })).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });
});
