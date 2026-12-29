import React from 'react';
import { Button } from '@grafana/ui';

export type WorkshopDialog = 'presenter' | 'attendee';

export function WorkshopStartButtons({ onOpen }: { onOpen: (dialog: WorkshopDialog) => void }) {
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        icon="users-alt"
        onClick={() => onOpen('presenter')}
        tooltip="Start a live session to broadcast your actions to attendees"
      >
        Start live session
      </Button>
      <Button
        size="sm"
        variant="secondary"
        icon="user"
        onClick={() => onOpen('attendee')}
        tooltip="Join an existing live session"
      >
        Join live session
      </Button>
    </>
  );
}
