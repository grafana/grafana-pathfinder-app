import { getActiveTabUrl, getContentKeyOverride } from '../../global-state/content-key';

let privateActions = 0;

export function isPrivateCDNTelemetry(...values: unknown[]): boolean {
  return (
    privateActions > 0 ||
    [getActiveTabUrl(), getContentKeyOverride(), ...values].some(
      (value) =>
        typeof value === 'string' &&
        (value.startsWith('private-cdn:') || value === 'private-cdn' || value === 'private_cdn')
    )
  );
}

// Keep asynchronous and nested reports private even after the active tab changes.
export function beginPrivateCDNTelemetry(): () => void {
  privateActions++;
  return () => {
    privateActions--;
  };
}
