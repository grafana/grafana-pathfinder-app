const FOCUS_TTL_MS = 10_000;

let requestedAt = 0;

// Time-limited so a pop-out that never mounts cannot redirect a later manual open.
export function requestSpotlightHubFocus(): void {
  requestedAt = Date.now();
}

export function consumeSpotlightHubFocus(): boolean {
  const requested = requestedAt > 0 && Date.now() - requestedAt <= FOCUS_TTL_MS;
  requestedAt = 0;
  return requested;
}
