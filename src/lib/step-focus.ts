// A Next or Previous replaces the step on screen, and the control that was focused goes with it, so keyboard focus
// would fall to <body>. The navigation asks for the new step's heading to take focus once that step is on screen.
// A request names the step and the tab it was made for, so no other content that renders first can take it.
import { stripContentFile } from './guide-content-file';

const REQUEST_LIFETIME_MS = 15_000;

export interface StepFocusTarget {
  tabId: string;
  /** The URL of the step the navigation loads. */
  url: string;
}

interface StepFocusRequest extends StepFocusTarget {
  token: number;
  requestedAt: number;
}

let pending: StepFocusRequest | null = null;
let lastToken = 0;

// The page a step is fetched from (unstyled.html, or its content file) stands for the step's own URL.
const stepUrlOf = (url: string): string =>
  stripContentFile(url)
    .replace(/\/unstyled\.html$/, '')
    .replace(/\/+$/, '');

const sameStep = (a: string, b: string): boolean => stepUrlOf(a) === stepUrlOf(b);

/** Replaces any earlier request and returns a token that cancels this one alone. */
export function requestStepHeadingFocus(target: StepFocusTarget): number {
  lastToken += 1;
  pending = { ...target, token: lastToken, requestedAt: Date.now() };
  return lastToken;
}

/** Drops the request `token` names; with no token, whatever request is pending. A newer request is left alone. */
export function cancelStepHeadingFocus(token?: number): void {
  if (token === undefined || pending?.token === token) {
    pending = null;
  }
}

/** Drops the request unless it was made for `tabId`, which a switch to another tab leaves unanswered. */
export function cancelStepHeadingFocusExceptForTab(tabId: string): void {
  if (pending && pending.tabId !== tabId) {
    pending = null;
  }
}

/**
 * Moves focus to the first heading under `rootRef` when `contentUrl` is the step a navigation asked for, and
 * settles that request. Content at any other URL leaves the request and focus alone.
 */
export function focusRequestedStepHeading(rootRef: { readonly current: ParentNode | null }, contentUrl: string): void {
  const request = pending;
  if (!request || !sameStep(request.url, contentUrl)) {
    return;
  }
  pending = null;
  if (Date.now() - request.requestedAt > REQUEST_LIFETIME_MS) {
    return;
  }
  const heading = rootRef.current?.querySelector<HTMLElement>('h1, h2');
  if (!heading) {
    return;
  }
  if (!heading.hasAttribute('tabindex')) {
    heading.tabIndex = -1;
  }
  heading.focus({ preventScroll: true });
}
