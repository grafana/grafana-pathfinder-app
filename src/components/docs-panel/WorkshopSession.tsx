import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getAppEvents } from '@grafana/runtime';
import { useTheme2 } from '@grafana/ui';
import { NavigationManager } from '../../interactive-engine';
import { SessionProvider, useSession, ActionReplaySystem, ActionCaptureSystem } from '../../integrations/workshop';
import { LiveSessionTopBar } from './components/LiveSessionTopBar';
import { LiveSessionModals } from './components/LiveSessionModals';
import { ModalBackdrop } from './components/ModalBackdrop';
import { useDevModeLogger } from './hooks/useDevModeLogger';
import { isLearningJourneyUrl } from './utils/url-validation';
import type { LaunchSource } from '../../recovery';
import type { WorkshopDialog } from './components/WorkshopStartButtons';

interface WorkshopSessionProps {
  model: {
    openLearningJourney: (url: string, title: string, options: { source: LaunchSource }) => unknown;
    openDocsPage: (url: string, title: string, options: { source: LaunchSource }) => unknown;
  };
  className: string;
  buttonsClassName: string;
  tutorialUrl: string;
  dialog: WorkshopDialog | null;
  isDevMode: boolean;
  isLiveSessionsEnabled: boolean;
  onDialogChange: (dialog: WorkshopDialog | null) => void;
  onActiveChange: (isActive: boolean) => void;
}

export default function WorkshopSession(props: WorkshopSessionProps) {
  return (
    <SessionProvider>
      <WorkshopSessionContent {...props} />
    </SessionProvider>
  );
}

function WorkshopSessionContent({
  model,
  className,
  buttonsClassName,
  tutorialUrl,
  dialog,
  isDevMode,
  isLiveSessionsEnabled,
  onDialogChange,
  onActiveChange,
}: WorkshopSessionProps) {
  const theme = useTheme2();
  const logSession = useDevModeLogger(isDevMode);
  const [isHandRaised, setIsHandRaised] = useState(false);
  const [showHandRaiseQueue, setShowHandRaiseQueue] = useState(false);
  const handRaiseIndicatorRef = useRef<HTMLDivElement>(null);
  const closeDialog = () => onDialogChange(null);

  const {
    isActive: isSessionActive,
    sessionRole,
    sessionInfo,
    sessionManager,
    onEvent,
    endSession,
    attendeeMode,
    attendeeName,
    setAttendeeMode,
    handRaises,
  } = useSession();

  const [navigationManager] = React.useState(() => new NavigationManager());
  const actionReplayRef = useRef<ActionReplaySystem | null>(null);

  // Hand raise handler for attendees
  const handleHandRaiseToggle = useCallback(
    (isRaised: boolean) => {
      if (!sessionManager || !sessionInfo) {
        return;
      }

      setIsHandRaised(isRaised);

      // Send hand raise event to presenter
      sessionManager.sendToPresenter({
        type: 'hand_raise',
        sessionId: sessionInfo.sessionId,
        timestamp: Date.now(),
        senderId: sessionManager.getRole() || 'attendee',
        attendeeName: attendeeName || 'Anonymous',
        isRaised,
      });

      logSession(`[DocsPanel] Hand ${isRaised ? 'raised' : 'lowered'} by ${attendeeName}`);
    },
    [sessionManager, sessionInfo, attendeeName, logSession]
  );

  // Listen for hand raise events (presenter only)
  React.useEffect(() => {
    if (sessionRole !== 'presenter') {
      return;
    }

    logSession('[DocsPanel] Setting up hand raise event listener for presenter');

    const cleanup = onEvent((event) => {
      logSession('[DocsPanel] Presenter received event:', event.type, event);

      if (event.type === 'hand_raise') {
        if (event.isRaised) {
          // Show toast notification when someone raises their hand
          logSession('[DocsPanel] Showing toast for hand raise:', event.attendeeName);
          getAppEvents().publish({
            type: 'alert-success',
            payload: ['Live session', `${event.attendeeName} has raised their hand`],
          });
        }
      }
    });

    return cleanup;
  }, [sessionRole, onEvent, logSession]);

  useLayoutEffect(() => onActiveChange(isSessionActive), [isSessionActive, onActiveChange]);

  useEffect(() => {
    if (sessionRole !== 'presenter' || !sessionManager || !sessionInfo) {
      return;
    }
    const capture = new ActionCaptureSystem(sessionManager, sessionInfo.sessionId);
    capture.startCapture();
    return () => capture.stopCapture();
  }, [sessionRole, sessionManager, sessionInfo, logSession]);

  // Initialize ActionReplaySystem when joining as attendee
  useEffect(() => {
    if (sessionRole === 'attendee' && navigationManager && attendeeMode && !actionReplayRef.current) {
      logSession(`[DocsPanel] Initializing ActionReplaySystem for attendee in ${attendeeMode} mode`);
      actionReplayRef.current = new ActionReplaySystem(attendeeMode, navigationManager);
    }

    // Update mode if it changes
    if (sessionRole === 'attendee' && actionReplayRef.current && attendeeMode) {
      actionReplayRef.current.setMode(attendeeMode);
      logSession(`[DocsPanel] Updated ActionReplaySystem mode to ${attendeeMode}`);
    }

    // Cleanup when leaving session
    if (sessionRole !== 'attendee' && actionReplayRef.current) {
      logSession('[DocsPanel] Cleaning up ActionReplaySystem');
      actionReplayRef.current = null;
    }
  }, [sessionRole, attendeeMode, logSession, navigationManager]);

  // Listen for session events and replay them (attendee only)
  useEffect(() => {
    if (sessionRole !== 'attendee' || !actionReplayRef.current) {
      return;
    }

    logSession('[DocsPanel] Setting up event listener for attendee');

    const cleanup = onEvent((event) => {
      logSession('[DocsPanel] Received event:', event.type);

      // Handle session end
      if (event.type === 'session_end') {
        logSession('[DocsPanel] Presenter ended the session');
        endSession();

        // Show notification to attendee
        getAppEvents().publish({
          type: 'alert-warning',
          payload: ['Session ended', 'The presenter has ended the live session.'],
        });

        return;
      }

      // Replay other events
      actionReplayRef.current?.handleEvent(event);
    });

    return cleanup;
  }, [sessionRole, onEvent, endSession, logSession]);

  // Auto-open tutorial when joining session as attendee
  useEffect(() => {
    if (sessionRole === 'attendee' && sessionInfo?.config.tutorialUrl) {
      logSession('[DocsPanel] Auto-opening tutorial:', sessionInfo.config.tutorialUrl);

      const url = sessionInfo.config.tutorialUrl;
      const title = sessionInfo.config.name;

      // The presenter coordinates location for attendees; treat as
      // aligned-by-construction so the implied-0th-step prompt doesn't
      // second-guess them.
      const opts = { source: 'live_session_attendee' as const };

      // Open the tutorial in a new tab
      if (isLearningJourneyUrl(url)) {
        model.openLearningJourney(url, title, opts);
      } else {
        model.openDocsPage(url, title, opts);
      }
    }
  }, [sessionRole, sessionInfo, model, logSession]);

  return (
    <>
      <LiveSessionTopBar
        className={className}
        liveSessionButtonsClassName={buttonsClassName}
        isLiveSessionsEnabled={isLiveSessionsEnabled}
        isSessionActive={isSessionActive}
        sessionRole={sessionRole}
        sessionInfo={sessionInfo}
        sessionManager={sessionManager}
        handRaises={handRaises}
        handRaiseIndicatorRef={handRaiseIndicatorRef}
        attendeeMode={attendeeMode}
        setAttendeeMode={setAttendeeMode}
        actionReplayRef={actionReplayRef}
        isHandRaised={isHandRaised}
        onHandRaiseToggle={handleHandRaiseToggle}
        onShowPresenterControls={() => onDialogChange('presenter')}
        onShowAttendeeJoin={() => onDialogChange('attendee')}
        onShowHandRaiseQueue={() => setShowHandRaiseQueue(true)}
        endSession={endSession}
        logSession={logSession}
      />
      <LiveSessionModals
        theme={theme}
        showPresenterControls={dialog === 'presenter'}
        isSessionActive={isSessionActive}
        sessionRole={sessionRole}
        showAttendeeJoin={dialog === 'attendee'}
        showHandRaiseQueue={showHandRaiseQueue}
        handRaises={handRaises}
        handRaiseIndicatorRef={handRaiseIndicatorRef}
        presenterTutorialUrl={tutorialUrl}
        onClosePresenterControls={closeDialog}
        onCloseAttendeeJoin={closeDialog}
        onAttendeeJoined={closeDialog}
        onCloseHandRaiseQueue={() => setShowHandRaiseQueue(false)}
      />

      <ModalBackdrop visible={dialog !== null} onClose={closeDialog} />
    </>
  );
}
