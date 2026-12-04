// A Next or Previous replaces the step on screen, and the control that was focused goes with it, so keyboard focus
// would fall to <body>. The navigation asks for the new step's heading to take focus once that step is on screen.
const REQUEST_LIFETIME_MS = 15_000;

let requestedAt: number | null = null;

export function requestStepHeadingFocus(): void {
  requestedAt = Date.now();
}

export function cancelStepHeadingFocus(): void {
  requestedAt = null;
}

/** Moves focus to the first heading under `rootRef` if a navigation asked for it, and always settles the request. */
export function focusRequestedStepHeading(rootRef: { readonly current: ParentNode | null }): void {
  const wasRequested = requestedAt !== null && Date.now() - requestedAt <= REQUEST_LIFETIME_MS;
  requestedAt = null;
  const heading = wasRequested ? rootRef.current?.querySelector<HTMLElement>('h1, h2') : null;
  if (!heading) {
    return;
  }
  if (!heading.hasAttribute('tabindex')) {
    heading.tabIndex = -1;
  }
  heading.focus({ preventScroll: true });
}
