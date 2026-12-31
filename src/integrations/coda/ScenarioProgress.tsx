import React, { useEffect, useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { Icon, Spinner, useStyles2 } from '@grafana/ui';
import {
  CODA_SCENARIO_PENDING,
  vmScenario,
  type CodaScenarioFailure,
  type CodaScenarioStatus,
  type CodaScenarioStep,
} from '@grafana/coda-client';
import { scenarioStatus, type LifetimeVM } from './coda-api';

const POLL_MS = 3000;

/**
 * A sandbox's scenario: `undefined` until the sandbox has been looked up,
 * `null` when it was started without one, otherwise how far it has got.
 */
export type ScenarioProgressState = CodaScenarioStatus | null | undefined;

// The sandbox reports only which step it is on. Nothing it prints is shown.
const STEPS: Record<CodaScenarioStep, string> = {
  fetch: 'Downloading the scenario',
  pull: 'Pulling its container images',
  start: 'Starting its services',
  ready: 'Waiting for its services to be ready',
};

const FAILURES: Record<CodaScenarioFailure, string> = {
  startup_missing: 'The package startup script is missing.',
  startup_timeout: 'The package took too long to start.',
  fetch_failed: 'The scenario could not be downloaded.',
  scenario_not_found: 'That commit has no such scenario directory.',
  manifest_invalid: 'The scenario has no Compose file, or its coda-scenario.json is not valid.',
  pull_failed: 'An image could not be pulled.',
  start_failed: 'A service did not start. Nothing is built in a sandbox.',
  ready_timeout: 'The services started and did not become ready in time.',
  internal: 'The sandbox could not prepare the scenario.',
  unknown: 'The sandbox reported something this version does not understand.',
};

/**
 * Follows the scenario of the sandbox a terminal is connected to. The sandbox
 * says whether it has one, so a terminal that joined an existing sandbox
 * follows that sandbox's scenario whatever the guide asked for.
 */
export function useScenarioProgress(vm: LifetimeVM | undefined, vmId: string | null): ScenarioProgressState {
  const [progress, setProgress] = useState<{ vmId: string; status: CodaScenarioStatus }>();
  const known = !!vm && vm.id === vmId;
  const prepared = known && !!vmScenario(vm);
  useEffect(() => {
    if (!vmId || !prepared) {
      return undefined;
    }
    let alive = true;
    let timer: number | undefined;
    const poll = async () => {
      let next: CodaScenarioStatus | undefined;
      try {
        next = await scenarioStatus(vmId);
      } catch {
        // The file route is busy or the sandbox is still starting. Ask again.
      }
      if (!alive) {
        return;
      }
      if (next) {
        setProgress({ vmId, status: next });
        if (next.state !== 'preparing') {
          return;
        }
      }
      timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [vmId, prepared]);
  if (!vmId || !known) {
    return undefined;
  }
  if (!prepared) {
    return null;
  }
  return progress?.vmId === vmId ? progress.status : CODA_SCENARIO_PENDING;
}

/** One row under the terminal's header while a scenario is starting, or if it failed. */
export function ScenarioProgress({ status }: { status: ScenarioProgressState }) {
  const styles = useStyles2(getStyles);
  if (!status || status.state === 'ready') {
    return null;
  }
  if (status.state === 'failed') {
    return (
      <div className={styles.row} role="alert" data-testid="coda-scenario-progress">
        <Icon name="exclamation-triangle" className={styles.failed} />
        <span>The scenario did not start. {FAILURES[status.code ?? 'unknown']} The terminal still works.</span>
      </div>
    );
  }
  return (
    <div className={styles.row} role="status" data-testid="coda-scenario-progress">
      <Spinner inline size="sm" />
      <span>
        Preparing the scenario: {STEPS[status.step].toLowerCase()} (step {status.index} of {status.total}).
      </span>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  row: css({
    label: 'coda-scenario-progress',
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.5, 1),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  failed: css({ color: theme.colors.warning.text }),
});
