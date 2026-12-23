import { SandboxLifetime } from './SandboxLifetime';
/**
 * Coda Terminal Panel
 *
 * A collapsible, vertically-resizable terminal panel for the sidebar.
 * Provides an interactive sandbox environment for running commands
 * while following tutorials.
 *
 * This is an experimental feature gated behind dev mode.
 */

import React, { useEffect, useRef, useCallback, useState } from 'react';
import { useStyles2, useTheme2, Spinner, Icon, IconButton, Button, Input, Dropdown, Menu } from '@grafana/ui';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SerializeAddon } from '@xterm/addon-serialize';
import { SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';

import { useCodaSessionEligibility, workspaceAccessMessage } from './useCodaAvailability.hook';
import { useTerminalLive, ConnectionStatus } from './useTerminalLive.hook';
import { useTerminalContext } from './TerminalContext';
import { getTerminalPanelStyles } from './terminal-panel.styles';
import { TERMINAL_FONT_FAMILY, xtermTheme } from './xterm-theme';
import { testIds } from '../../constants/testIds';
import {
  setTerminalOpen,
  getTerminalHeight,
  setTerminalHeight,
  MIN_HEIGHT,
  MAX_HEIGHT,
  getWasConnected,
  setWasConnected,
  getScrollback,
  setScrollback,
  clearScrollback,
  getLastVmOpts,
} from './terminal-storage';
import { WorkspaceLink } from './WorkspaceLink';
import { logger } from '../../lib/logging';
import { assertExhaustive } from '../../lib/assert-exhaustive';
import { SandboxRecovery } from './SandboxRecovery';
import { ScenarioProgress, useScenarioProgress } from './ScenarioProgress';
import { VmExpiryIndicator } from './VmExpiryIndicator';

interface TerminalPanelProps {
  /** Callback when panel is closed via X button */
  onClose?: () => void;
}

export function TerminalPanel({ onClose }: TerminalPanelProps) {
  const styles = useStyles2(getTerminalPanelStyles);
  const terminalInstanceRef = useRef<Terminal | null>(null);
  const theme = useTheme2();
  // The terminal is created once, so it reads the theme through a ref and the
  // effect below reassigns it when Grafana switches between light and dark.
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
    const terminal = terminalInstanceRef.current;
    if (terminal) {
      terminal.options.theme = xtermTheme(theme);
    }
  }, [theme]);
  const terminalRef = useRef<HTMLDivElement>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const serializeAddonRef = useRef<SerializeAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const autoReconnectAttemptedRef = useRef(false);

  // UI state - default to collapsed to save vertical space
  // User preference is saved when they collapse/expand
  const [isExpanded, setIsExpanded] = useState(false);
  const [height, setHeight] = useState(() => getTerminalHeight());
  const [isResizing, setIsResizing] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Grafana Live connection - pass ref, not current value (React hooks/refs rule)
  const {
    status,
    connect,
    disconnect,
    resize,
    sendCommand,
    error,
    unreachableVmId,
    sessionId,
    vmId,
    vmExpiresAt,
    lifetimeVM,
    onExpiryChange,
  } = useTerminalLive({
    terminalRef: terminalInstanceRef,
  });

  // Register with shared context so TerminalStep components can send commands
  const terminalCtx = useTerminalContext();
  const unregisterTerminal = terminalCtx?._unregister;
  useEffect(() => () => unregisterTerminal?.(), [unregisterTerminal]);
  useEffect(() => {
    terminalCtx?._register({ status, sessionId, error, connect, disconnect, sendCommand });
  }, [terminalCtx, status, sessionId, error, connect, disconnect, sendCommand]);

  // A sandbox started with a scenario prepares its workload after the terminal
  // connects. Guide steps that need the workload wait on this.
  const scenario = useScenarioProgress(lifetimeVM, status === 'connected' ? vmId : null);
  const setScenario = terminalCtx?._setScenario;
  useEffect(() => setScenario?.(scenario), [setScenario, scenario]);

  // Sync: when something calls context.openTerminal, the context sets its
  // isExpanded flag. Mirror that into the panel's local state so we actually
  // show the expanded terminal.
  useEffect(() => {
    if (terminalCtx?.isExpanded && !isExpanded) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror the shared terminal context's expanded flag into local state and notify the parent
      setIsExpanded(true);
      setTerminalOpen(true);
    }
  }, [terminalCtx?.isExpanded, isExpanded]);

  // Track connection state for auto-reconnect.
  // Only set wasConnected(true) on successful connection. Clear it on error
  // only during the initial connect attempt (autoReconnectAttemptedRef gates
  // this) — NOT when an established session hits a transient error — so that
  // page refresh still triggers auto-reconnect for a VM that was working.
  const [everConnected, setEverConnected] = useState(status === 'connected');
  if (status === 'connected' && !everConnected) {
    setEverConnected(true);
  }
  useEffect(() => {
    if (status === 'connected') {
      setWasConnected(true);
    } else if (status === 'error' && !everConnected) {
      setWasConnected(false);
    }
  }, [status, everConnected]);

  const [showReconnecting, setShowReconnecting] = useState(false);
  const [previousStatus, setPreviousStatus] = useState(status);
  if (previousStatus !== status) {
    setPreviousStatus(status);
    setShowReconnecting(false);
  }
  const isRecovering = status === 'connecting' && everConnected;
  useEffect(() => {
    if (!isRecovering) {
      return;
    }
    const timer = window.setTimeout(() => setShowReconnecting(true), 2000);
    return () => window.clearTimeout(timer);
  }, [isRecovering]);
  // Keep brief transport blips out of the status UI; actions still use real status.
  const displayStatus = isRecovering && !showReconnecting ? 'connected' : status;

  const access = useCodaSessionEligibility(true);
  const accessMessage = workspaceAccessMessage(access);

  // Auto-reconnect on mount if user was previously connected (page refresh).
  // Restores the previous VM template/app/scenario so the correct VM type is used.
  // Routes through context so activeVmOptsRef stays in sync.
  useEffect(() => {
    const wasConn = getWasConnected();
    const hasTerminal = !!terminalInstanceRef.current;
    const alreadyAttempted = autoReconnectAttemptedRef.current;
    const savedOpts = getLastVmOpts();
    if (!accessMessage && !alreadyAttempted && wasConn && hasTerminal && status === 'disconnected') {
      autoReconnectAttemptedRef.current = true;
      const timer = setTimeout(() => {
        if (terminalCtx) {
          terminalCtx.connect(savedOpts);
        } else {
          connect(savedOpts);
        }
      }, 100);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [accessMessage, connect, status, terminalCtx]);

  // Initialize terminal once on mount - keep alive across collapse/expand
  useEffect(() => {
    // Only initialize once when DOM element exists
    if (!terminalRef.current || terminalInstanceRef.current) {
      return;
    }

    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: TERMINAL_FONT_FAMILY,
      allowProposedApi: true,
      theme: xtermTheme(themeRef.current),
    });

    // Core addons
    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();
    const serializeAddon = new SerializeAddon();
    const searchAddon = new SearchAddon();

    terminal.loadAddon(fitAddon);
    terminal.loadAddon(webLinksAddon);
    terminal.loadAddon(serializeAddon);
    terminal.loadAddon(searchAddon);
    terminal.open(terminalRef.current);

    // Swallow the terminal colour queries instead of answering them. xterm
    // replies to OSC 10/11/12 through `onData`, and `onData` is piped straight
    // to the PTY, so over a relay the reply lands after the asking program has
    // exited and restored termios ECHO — and the shell echoes it as text. That
    // is where an `11;rgb:…` line came from: our own `theme.background`
    // read back to us. Returning true pre-empts xterm's built-in handler,
    // because OscParser dispatches last-registered-first and breaks on true.
    for (const code of [10, 11, 12]) {
      terminal.parser.registerOscHandler(code, () => true);
    }

    // WebGL addon for GPU-accelerated rendering (with fallback)
    try {
      const webglAddon = new WebglAddon();
      webglAddon.onContextLoss(() => {
        webglAddon.dispose();
        webglAddonRef.current = null;
      });
      terminal.loadAddon(webglAddon);
      webglAddonRef.current = webglAddon;
    } catch {
      // WebGL not available, falls back to canvas renderer
    }

    terminalInstanceRef.current = terminal;
    fitAddonRef.current = fitAddon;
    serializeAddonRef.current = serializeAddon;
    searchAddonRef.current = searchAddon;

    // Check for saved scrollback and restore if present (after page refresh)
    const savedScrollback = getScrollback();
    if (savedScrollback) {
      terminal.write(savedScrollback);
      terminal.writeln('\r\n\x1b[90m--- Session restored ---\x1b[0m\r\n');
      clearScrollback();
    } else {
      terminal.writeln('Click "Connect" to start your session.');
    }

    // REACT: cleanup terminal on unmount only (R1)
    return () => {
      // Save scrollback before unmounting if connected
      if (serializeAddonRef.current) {
        try {
          const serialized = serializeAddonRef.current.serialize();
          setScrollback(serialized);
        } catch {
          // Ignore serialization errors
        }
      }
      terminal.dispose();
      terminalInstanceRef.current = null;
      fitAddonRef.current = null;
      serializeAddonRef.current = null;
      searchAddonRef.current = null;
      if (webglAddonRef.current) {
        webglAddonRef.current.dispose();
        webglAddonRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const container = terminalRef.current;
    if (!container || !isExpanded) {
      return;
    }

    let frame: number | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let lastSent: { rows: number; cols: number } | undefined;
    const fit = () => {
      frame = undefined;
      const terminal = terminalInstanceRef.current;
      const addon = fitAddonRef.current;
      if (!terminal || !addon || container.clientWidth <= 0 || container.clientHeight <= 0) {
        return;
      }
      const dimensions = addon.proposeDimensions();
      if (
        !dimensions ||
        !Number.isFinite(dimensions.rows) ||
        !Number.isFinite(dimensions.cols) ||
        dimensions.rows < 1 ||
        dimensions.cols < 2
      ) {
        return;
      }
      if (terminal.rows !== dimensions.rows || terminal.cols !== dimensions.cols) {
        addon.fit();
      }
      if (status === 'connected' && (lastSent?.rows !== terminal.rows || lastSent?.cols !== terminal.cols)) {
        resize(terminal.rows, terminal.cols);
        lastSent = { rows: terminal.rows, cols: terminal.cols };
      }
    };
    const scheduleFit = () => {
      if (frame === undefined) {
        frame = requestAnimationFrame(fit);
      }
    };
    const observer = new ResizeObserver(() => {
      // Fitting clears xterm's canvas; wait for the drag to settle before repainting.
      clearTimeout(settleTimer);
      settleTimer = setTimeout(scheduleFit, 80);
    });
    observer.observe(container);
    scheduleFit();
    return () => {
      observer.disconnect();
      clearTimeout(settleTimer);
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  }, [isExpanded, resize, status]);

  // Resize drag handling
  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setIsResizing(true);

      const startY = e.clientY;
      const startHeight = height;
      // REACT: track current height to avoid stale closure in handleMouseUp (R2)
      let currentHeight = startHeight;

      const handleMouseMove = (moveEvent: MouseEvent) => {
        // Dragging up increases height, dragging down decreases
        const deltaY = startY - moveEvent.clientY;
        const newHeight = Math.min(Math.max(startHeight + deltaY, MIN_HEIGHT), MAX_HEIGHT);
        currentHeight = newHeight;
        setHeight(newHeight);
      };

      const handleMouseUp = () => {
        setIsResizing(false);
        // REACT: use tracked value instead of stale closure (R2)
        setTerminalHeight(currentHeight);
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };

      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    },
    [height]
  );

  // Toggle expand/collapse - keep connection alive when collapsed
  const handleToggleExpand = useCallback(() => {
    const newExpanded = !isExpanded;
    setIsExpanded(newExpanded);
    setTerminalOpen(newExpanded);
    terminalCtx?.setIsExpanded(newExpanded);
  }, [isExpanded, terminalCtx]);

  // Connect handler — restores the last VM template/app/scenario so the
  // panel's Connect button reconnects to the same VM type the user had.
  // Routes through the context so activeVmOptsRef and storage stay in sync.
  const handleConnect = useCallback(() => {
    if (!terminalInstanceRef.current) {
      logger.warn('[CodaTerminal] Terminal not initialized yet');
      return;
    }
    const savedOpts = getLastVmOpts();
    if (terminalCtx) {
      terminalCtx.connect(savedOpts);
    } else {
      connect(savedOpts);
    }
  }, [connect, terminalCtx]);

  // Disconnect handler — routes through context so pending reconnect timers
  // are cancelled, matching how handleConnect routes through context.
  const handleDisconnect = useCallback(() => {
    setWasConnected(false);
    setEverConnected(false);
    clearScrollback();
    if (terminalInstanceRef.current) {
      terminalInstanceRef.current.writeln('\r\n\x1b[31mDisconnected.\x1b[0m');
    }
    if (terminalCtx) {
      terminalCtx.disconnect();
    } else {
      disconnect();
    }
  }, [disconnect, terminalCtx]);

  // Search handlers
  const handleSearchToggle = useCallback(() => {
    setShowSearch((prev) => !prev);
    if (showSearch) {
      setSearchQuery('');
    }
  }, [showSearch]);

  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  }, []);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (!searchAddonRef.current) {
        return;
      }
      if (e.key === 'Enter') {
        if (e.shiftKey) {
          searchAddonRef.current.findPrevious(searchQuery);
        } else {
          searchAddonRef.current.findNext(searchQuery);
        }
      } else if (e.key === 'Escape') {
        setShowSearch(false);
        setSearchQuery('');
      }
    },
    [searchQuery]
  );

  const handleSearchNext = useCallback(() => {
    searchAddonRef.current?.findNext(searchQuery);
  }, [searchQuery]);

  const handleSearchPrev = useCallback(() => {
    searchAddonRef.current?.findPrevious(searchQuery);
  }, [searchQuery]);

  // Status helpers
  const getStatusDotClass = (s: ConnectionStatus) => {
    switch (s) {
      case 'connected':
        return styles.statusConnected;
      case 'connecting':
        return styles.statusConnecting;
      case 'error':
        return styles.statusError;
      case 'disconnected':
        return styles.statusDisconnected;
      default:
        assertExhaustive(s);
        return styles.statusDisconnected;
    }
  };

  const getStatusText = (s: ConnectionStatus) => {
    switch (s) {
      case 'connected':
        return 'Connected';
      case 'connecting':
        return isRecovering ? 'Reconnecting...' : 'Connecting...';
      case 'error':
        return 'Disconnected';
      case 'disconnected':
        return 'Disconnected';
      default:
        assertExhaustive(s);
        return 'Disconnected';
    }
  };

  const isConnecting = status === 'connecting';
  const canConnect = !isConnecting && status !== 'connected';
  const canDisconnect = status === 'connected';
  const canCancel = isConnecting;
  const renderVmExpiry = () =>
    status === 'connected' && vmExpiresAt ? (
      <VmExpiryIndicator key={vmExpiresAt} expiresAt={vmExpiresAt} className={styles.expiryIndicator} />
    ) : null;

  // Always render terminal div to keep it alive across collapse/expand
  // Use display:none to hide when collapsed instead of unmounting
  return (
    <>
      {/* Collapsed view - clickable bar to expand */}
      {!isExpanded && (
        <div className={`${styles.container} ${styles.collapsed}`} ref={containerRef}>
          <div
            className={styles.collapsedBar}
            onClick={handleToggleExpand}
            role="button"
            tabIndex={0}
            data-testid={testIds.codaTerminal.collapsedBar}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                handleToggleExpand();
              }
            }}
            aria-expanded={false}
            aria-label="Expand terminal panel"
          >
            <div className={styles.headerLeft}>
              <Icon name="code-branch" size="sm" />
              <span className={styles.title}>Terminal</span>
              {vmId && (
                <span className={styles.vmIdentity} title={`Sandbox: ${vmId}`} aria-label={`Sandbox ${vmId}`}>
                  #{vmId.slice(-6)}
                </span>
              )}
              <div
                className={styles.statusIndicator}
                role="status"
                aria-label={getStatusText(displayStatus)}
                title={getStatusText(displayStatus)}
              >
                {displayStatus === 'connecting' ? (
                  <Spinner size="xs" />
                ) : (
                  <div className={`${styles.statusDot} ${getStatusDotClass(displayStatus)}`} />
                )}
                {displayStatus !== 'connected' && <span>{getStatusText(displayStatus)}</span>}
              </div>
              {renderVmExpiry()}
            </div>
            <div className={styles.headerRight}>
              <span data-testid={testIds.codaTerminal.pathfinderExpand}>
                <IconButton
                  name="angle-up"
                  size="sm"
                  aria-label="Expand terminal"
                  tooltip="Expand terminal"
                  data-testid={testIds.codaTerminal.expandButton}
                />
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Expanded view - full terminal panel */}
      <div
        className={`${styles.container} ${styles.expanded}`}
        ref={containerRef}
        style={{
          height: `${height}px`,
          // Hide when collapsed but keep in DOM to preserve terminal instance
          display: isExpanded ? 'flex' : 'none',
        }}
        data-testid={testIds.codaTerminal.panel}
      >
        {unreachableVmId && (
          <SandboxRecovery
            key={unreachableVmId}
            vmId={unreachableVmId}
            onReplace={(options) => {
              if (terminalCtx) {
                terminalCtx.connect(options);
              } else {
                void connect(options);
              }
            }}
          />
        )}
        {/* Resize handle */}
        <div
          className={styles.resizeHandle}
          onMouseDown={handleResizeStart}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize terminal panel"
          data-testid={testIds.codaTerminal.resizeHandle}
          style={{ cursor: isResizing ? 'ns-resize' : undefined }}
        />

        {/* Header */}
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <Icon name="code-branch" size="sm" />
            <span className={styles.title}>Terminal</span>
            {vmId && (
              <span className={styles.vmIdentity} title={`Sandbox: ${vmId}`} aria-label={`Sandbox ${vmId}`}>
                #{vmId.slice(-6)}
              </span>
            )}
            <div
              className={styles.statusIndicator}
              role="status"
              aria-label={getStatusText(displayStatus)}
              title={getStatusText(displayStatus)}
            >
              {displayStatus === 'connecting' ? (
                <Spinner size="xs" />
              ) : (
                <div className={`${styles.statusDot} ${getStatusDotClass(displayStatus)}`} />
              )}
              {displayStatus !== 'connected' && <span>{getStatusText(displayStatus)}</span>}
            </div>
            {isExpanded && renderVmExpiry()}
          </div>
          <div className={styles.headerRight}>
            {canConnect && accessMessage && <span role="status">{accessMessage}</span>}
            {canConnect && !accessMessage && (
              <Button
                size="sm"
                variant="primary"
                onClick={handleConnect}
                className={styles.headerButton}
                data-testid={testIds.codaTerminal.connectButton}
              >
                {status === 'error' ? 'Retry' : 'Connect'}
              </Button>
            )}

            {canCancel && (
              <Button
                size="sm"
                variant="secondary"
                onClick={handleDisconnect}
                className={styles.headerButton}
                data-testid={testIds.codaTerminal.cancelButton}
              >
                Cancel
              </Button>
            )}

            {status === 'connected' && vmId && (
              <SandboxLifetime
                key={vmId}
                vm={lifetimeVM}
                vmId={vmId}
                onExtended={onExpiryChange}
                className={styles.headerButton}
              />
            )}

            <WorkspaceLink connected={status === 'connected'} vmId={vmId} className={styles.headerButton} />

            <IconButton
              name="search"
              size="sm"
              aria-label="Search"
              tooltip="Search in terminal (Ctrl+F)"
              onClick={handleSearchToggle}
              data-testid={testIds.codaTerminal.searchToggle}
            />

            {(canDisconnect || onClose) && (
              <Dropdown
                placement="top-end"
                overlay={
                  <Menu>
                    {canDisconnect && (
                      <Menu.Item
                        label="Disconnect"
                        icon="plug"
                        onClick={handleDisconnect}
                        testId={testIds.codaTerminal.disconnectButton}
                      />
                    )}
                    {onClose && (
                      <Menu.Item
                        label="Close terminal"
                        icon="times"
                        onClick={onClose}
                        testId={testIds.codaTerminal.closeButton}
                      />
                    )}
                  </Menu>
                }
              >
                <Button
                  variant="secondary"
                  fill="text"
                  size="sm"
                  icon="ellipsis-v"
                  aria-label="Terminal actions"
                  tooltip="Terminal actions"
                />
              </Dropdown>
            )}

            <IconButton
              name="angle-down"
              size="sm"
              aria-label="Collapse"
              tooltip="Collapse terminal"
              onClick={handleToggleExpand}
              data-testid={testIds.codaTerminal.collapseButton}
            />
          </div>
        </div>

        {error && (
          <div className={styles.connectionNotice} role="alert">
            <Icon name="info-circle" size="sm" />
            <span>{error}</span>
          </div>
        )}

        {/* Search bar */}
        <ScenarioProgress status={scenario} />

        {showSearch && (
          <div className={styles.searchBar}>
            <Input
              value={searchQuery}
              onChange={handleSearchChange}
              onKeyDown={handleSearchKeyDown}
              placeholder="Search... (Enter=next, Shift+Enter=prev, Esc=close)"
              autoFocus
              width={30}
              data-testid={testIds.codaTerminal.searchInput}
            />
            <IconButton
              name="arrow-up"
              size="sm"
              aria-label="Previous"
              tooltip="Previous match"
              onClick={handleSearchPrev}
              data-testid={testIds.codaTerminal.searchPrev}
            />
            <IconButton
              name="arrow-down"
              size="sm"
              aria-label="Next"
              tooltip="Next match"
              onClick={handleSearchNext}
              data-testid={testIds.codaTerminal.searchNext}
            />
            <IconButton
              name="times"
              size="sm"
              aria-label="Close search"
              tooltip="Close"
              onClick={handleSearchToggle}
              data-testid={testIds.codaTerminal.searchClose}
            />
          </div>
        )}

        {/* Terminal - always mounted to preserve connection */}
        <div className={styles.terminalWrapper} ref={terminalRef} />
      </div>
    </>
  );
}

export default TerminalPanel;
