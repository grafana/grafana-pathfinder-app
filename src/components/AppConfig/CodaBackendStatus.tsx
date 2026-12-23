import React, { useEffect, useState } from 'react';
import { Alert, Text } from '@grafana/ui';
import { CODA_PLUGIN_ID, getCapabilities, type CodaCapabilities } from '../../integrations/coda/coda-api';
import { isCodaPluginAvailable, isCodaProbeSupported } from '../../integrations/coda/useCodaAvailability.hook';

type Status =
  | { kind: 'loading' }
  | { kind: 'grafana-too-old' }
  | { kind: 'not-installed' }
  | { kind: 'discovered'; capabilities: CodaCapabilities }
  | { kind: 'unreachable'; message: string };

export function CodaBackendStatus({ enabled, className }: { enabled: boolean; className?: string }) {
  // Lazily, not in the effect: the probe's absence is a property of the running
  // Grafana, fixed for the page load, so there is nothing to wait for.
  const [status, setStatus] = useState<Status>(() =>
    isCodaProbeSupported() ? { kind: 'loading' } : { kind: 'grafana-too-old' }
  );

  useEffect(() => {
    if (!enabled || !isCodaProbeSupported()) {
      return;
    }
    let cancelled = false;

    isCodaPluginAvailable()
      .then(async (available) => {
        if (cancelled) {
          return;
        }
        if (!available) {
          setStatus({ kind: 'not-installed' });
          return;
        }
        const capabilities = await getCapabilities();
        if (cancelled) {
          return;
        }
        setStatus({ kind: 'discovered', capabilities });
      })
      .catch((err) => {
        if (!cancelled) {
          setStatus({ kind: 'unreachable', message: err instanceof Error ? err.message : String(err) });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  if (!enabled) {
    return (
      <Alert severity="info" title="Feature overview" className={className}>
        <Text variant="body">
          Interactive sandbox environment in the sidebar. Requires the Coda app plugin to be installed and enabled with
          Wingbox.
        </Text>
      </Alert>
    );
  }

  switch (status.kind) {
    case 'loading':
      return null;

    case 'grafana-too-old':
      return (
        <Alert severity="info" title="This Grafana is too old for the terminal" className={className}>
          <Text variant="body">
            Detecting the <code>{CODA_PLUGIN_ID}</code> plugin needs Grafana 13.1 or later. The plugin may well be
            installed and working — interactive learning cannot tell on this version, so terminal blocks stay hidden
            from the block editor.
          </Text>
        </Alert>
      );

    case 'not-installed':
      return (
        <Alert severity="warning" title="Coda app plugin not found" className={className}>
          <Text variant="body">
            The terminal needs the <code>{CODA_PLUGIN_ID}</code> plugin installed and enabled. Terminal blocks stay
            hidden from the block editor until it is available.
          </Text>
        </Alert>
      );

    case 'unreachable':
      return (
        <Alert severity="error" title="Could not reach the Coda app plugin" className={className}>
          <Text variant="body">{status.message}</Text>
        </Alert>
      );

    case 'discovered': {
      const { workspaceStatus, templates } = status.capabilities;
      if (workspaceStatus === 'available') {
        return (
          <Alert severity="success" title="Coda is ready" className={className}>
            Workspace templates available: {templates.length}
          </Alert>
        );
      }
      const title =
        workspaceStatus === 'restricted'
          ? 'Workspace access is restricted'
          : workspaceStatus === 'unavailable'
            ? 'Workspaces are unavailable on this stack'
            : 'Could not verify workspace access';
      return <Alert severity="warning" title={title} className={className} />;
    }
  }
}
