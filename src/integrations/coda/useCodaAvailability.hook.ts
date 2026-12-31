import { usePathfinderPluginConfig } from '../../hooks';
import { useEffect, useRef, useState } from 'react';
import { isAppPluginEnabled, isAppPluginInstalled } from '@grafana/runtime';
import { isCodaTerminalEnabled } from '../../utils/coda-enablement';
import { recordSandboxUnavailable, type SandboxUnavailableReason } from '../../lib/telemetry/facade';
import { assertExhaustive } from '../../lib/assert-exhaustive';
import { CODA_PLUGIN_ID, codaRoleForbiddenMessage, getCapabilities, type CodaCapabilities } from './coda-api';

/**
 * Whether the Coda app plugin is installed and enabled. Pathfinder's terminal UI
 * lives here but the backend does not, so this must be checked at runtime rather
 * than declared as a hard plugin dependency — the terminal is optional.
 *
 * Resolved once per page load and cached: plugin installation does not change
 * without a Grafana restart.
 */
let cached: Promise<boolean> | undefined;

let cachedCapabilities: Promise<CodaCapabilities | null> | undefined;

/**
 * `isAppPluginEnabled` is served by Grafana core's own `@grafana/runtime` at
 * runtime, not bundled with this plugin — it is absent before core 13.1 and
 * calling it throws synchronously rather than rejecting, so no `.catch` can
 * cover it.
 */
export function isCodaProbeSupported(): boolean {
  return typeof isAppPluginEnabled === 'function';
}

function capabilitiesOnce(): Promise<CodaCapabilities | null> {
  if (!cachedCapabilities) {
    cachedCapabilities = getCapabilities().catch(() => null);
  }
  return cachedCapabilities;
}

function probeEnabled(): Promise<boolean> {
  return isCodaProbeSupported()
    ? isAppPluginEnabled(CODA_PLUGIN_ID).catch(() => false)
    : capabilitiesOnce().then((capabilities) => capabilities !== null);
}

/**
 * `isAppPluginEnabled` fetches the plugin's settings, so an absent Coda 404s and
 * core logs it as a fault; boot data answers for free. Anything short of a definite
 * "not installed" still asks. Keep the branch synchronous — an `await` defers
 * `capabilitiesOnce` past `loadCodaCapabilities` and costs a second request.
 */
export function isCodaPluginAvailable(): Promise<boolean> {
  if (!cached) {
    cached =
      typeof isAppPluginInstalled === 'function'
        ? isAppPluginInstalled(CODA_PLUGIN_ID).then(
            (installed) => (installed ? probeEnabled() : false),
            () => probeEnabled()
          )
        : probeEnabled();
  }
  return cached;
}

export function resetCodaAvailabilityCache(): void {
  cached = undefined;
  cachedCapabilities = undefined;
}

/**
 * `checking` on first paint, because the probe is async, and while `shouldProbe`
 * is false, because then it was never asked.
 *
 * Distinct from the boolean below: a caller that renders "Coda is unavailable"
 * needs to know the difference between "not installed" and "not asked yet", or
 * it flashes the failure on every mount.
 */
export type CodaPluginAvailability = 'checking' | 'available' | 'unavailable';

export function useCodaPluginAvailability(shouldProbe: boolean): CodaPluginAvailability {
  const [availability, setAvailability] = useState<CodaPluginAvailability>('checking');

  useEffect(() => {
    if (!shouldProbe) {
      return;
    }
    let cancelled = false;
    isCodaPluginAvailable().then((result) => {
      if (!cancelled) {
        setAvailability(result ? 'available' : 'unavailable');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [shouldProbe]);

  // Derived, not reset: a gate that shuts reads `checking` again rather than
  // serving the verdict it happened to catch while it was open.
  return shouldProbe ? availability : 'checking';
}

export function useCodaPluginAvailable(shouldProbe: boolean): boolean {
  return useCodaPluginAvailability(shouldProbe) === 'available';
}

/**
 * The two operator-owned gates on the sandbox terminal, as the configuration
 * page reports them (`CodaBackendStatus`): `isCodaTerminalEnabled` — the
 * `pathfinder.coda-terminal` flag, or dev mode plus `enableCodaTerminal` — then
 * the Coda plugin being installed and enabled.
 *
 * Registration — the third gate that page reports — is deliberately not probed
 * here. It needs a `/capabilities` round trip per caller, and an unregistered
 * backend already answers `coda_not_registered` on the first real request, so
 * the specific reason reaches the UI anyway.
 */
export type CodaTerminalGate = 'checking' | 'disabled' | 'plugin-missing' | 'configured';

export function useCodaTerminalGate(): CodaTerminalGate {
  const { config: pluginConfig } = usePathfinderPluginConfig();
  const enabled = isCodaTerminalEnabled(pluginConfig);
  const availability = useCodaPluginAvailability(enabled);

  if (!enabled) {
    return 'disabled';
  }
  if (availability === 'checking') {
    return 'checking';
  }
  return availability === 'available' ? 'configured' : 'plugin-missing';
}

export function loadCodaCapabilities(): Promise<CodaCapabilities | null> {
  if (!cachedCapabilities) {
    // Below 13.1 the availability probe *is* a capabilities read, so going
    // through it would spend a second request for an answer already in hand.
    if (!isCodaProbeSupported()) {
      return capabilitiesOnce();
    }
    cachedCapabilities = isCodaPluginAvailable()
      .then((available) => (available ? getCapabilities() : null))
      .catch(() => null);
  }
  return cachedCapabilities;
}

export type CodaSandboxEligibility =
  | { state: 'checking' }
  | { state: 'eligible' }
  | { state: 'role_forbidden' }
  | { state: 'unavailable' }
  | { state: 'unknown' };

const CHECKING: CodaSandboxEligibility = { state: 'checking' };

function readEligibility(capabilities: CodaCapabilities | null): CodaSandboxEligibility {
  switch (capabilities?.workspaceStatus) {
    case 'available':
      return { state: 'eligible' };
    case 'restricted':
      return { state: 'role_forbidden' };
    case 'unavailable':
      return { state: 'unavailable' };
    case 'unknown':
    case undefined:
      return { state: 'unknown' };
  }
}

export function workspaceAccessMessage(eligibility: CodaSandboxEligibility): string | null {
  switch (eligibility.state) {
    case 'checking':
      return 'Checking sandbox access…';
    case 'eligible':
      return null;
    case 'role_forbidden':
      return codaRoleForbiddenMessage();
    case 'unavailable':
      return 'Workspaces are unavailable on this stack.';
    case 'unknown':
      return 'Could not verify workspace access. Reload the page to try again.';
    default:
      assertExhaustive(eligibility);
      return 'Could not verify workspace access.';
  }
}

export function useCodaSessionEligibility(shouldLoad: boolean): CodaSandboxEligibility {
  const [eligibility, setEligibility] = useState<CodaSandboxEligibility>(CHECKING);

  useEffect(() => {
    if (!shouldLoad) {
      return;
    }
    let cancelled = false;
    loadCodaCapabilities().then((capabilities) => {
      if (!cancelled) {
        setEligibility(readEligibility(capabilities));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [shouldLoad]);

  return shouldLoad ? eligibility : CHECKING;
}

export function codaConfigGateMessage(
  gate: CodaTerminalGate,
  eligibility: CodaSandboxEligibility,
  subject: string
): string | null {
  switch (gate) {
    case 'disabled':
      return `${subject}, and the sandbox terminal is turned off for this Grafana. An administrator can enable it in the interactive learning configuration.`;
    case 'plugin-missing':
      return `${subject}, and the Coda app plugin is not installed or not enabled in this Grafana.`;
    case 'checking':
    case 'configured':
      break;
    default:
      assertExhaustive(gate);
  }
  const reason = workspaceAccessMessage(eligibility);
  return reason ? `${subject}. ${reason}` : null;
}

/**
 * Why a sandbox action cannot succeed, or null if it can (or if the availability
 * probe has not resolved yet, in which case the caller should keep waiting).
 *
 * `terminalWired` is the load-bearing half: `TerminalProvider` mounts
 * unconditionally while `TerminalPanel` — which registers the real `connect` —
 * is gated, so without this check `openTerminal` silently no-ops and the caller
 * offers a control wired to nothing.
 */
export function codaUnavailableMessage(
  gate: CodaTerminalGate,
  eligibility: CodaSandboxEligibility,
  terminalWired: boolean,
  subject: string
): string | null {
  const configReason = codaConfigGateMessage(gate, eligibility, subject);
  if (configReason) {
    return configReason;
  }
  if (gate === 'checking') {
    return null;
  }
  return terminalWired ? null : `${subject}, and the sandbox terminal is not available here.`;
}

/**
 * The same ladder as `codaUnavailableMessage`, as a closed set for telemetry.
 * Kept in step with it deliberately — a rung that produces a message but no
 * signal is the case an operator cannot see.
 */
function codaUnavailableReason(
  gate: CodaTerminalGate,
  eligibility: CodaSandboxEligibility,
  terminalWired: boolean
): SandboxUnavailableReason | null {
  if (gate === 'disabled') {
    return 'terminal-disabled';
  }
  if (gate === 'plugin-missing') {
    return 'plugin-missing';
  }
  if (eligibility.state === 'role_forbidden') {
    return 'role-forbidden';
  }
  if (gate === 'checking') {
    return null;
  }
  return terminalWired ? null : 'panel-not-registered';
}

/**
 * Emits one `pathfinder_sandbox_unavailable` per block that had to degrade, and
 * only when the rung changes — the probe resolving mid-mount must not count as
 * a second degradation.
 *
 * `TELEMETRY.md`'s decision rule requires a typed signal for a degradation
 * ladder, and this one has four rungs that look identical from the outside: an
 * unavailable sandbox and an unused one are the same absence of activity.
 */
export function useReportSandboxUnavailable(
  gate: CodaTerminalGate,
  eligibility: CodaSandboxEligibility,
  terminalWired: boolean,
  blockType: string
): void {
  const reason = codaUnavailableReason(gate, eligibility, terminalWired);
  const reportedRef = useRef<SandboxUnavailableReason | null>(null);

  useEffect(() => {
    if (!reason || reportedRef.current === reason) {
      return;
    }
    reportedRef.current = reason;
    recordSandboxUnavailable(reason, blockType);
  }, [reason, blockType]);
}
