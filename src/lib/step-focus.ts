// Next and Previous replace the focused control, so the new step's heading takes focus once it is on screen.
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

/** Drops the request `token` names; no token, or a newer request, leaves the pending one alone. */
export function cancelStepHeadingFocus(token: number | undefined): void {
  if (token !== undefined && pending?.token === token) {
    pending = null;
  }
}

export function __resetStepHeadingFocusForTests(): void {
  pending = null;
}

/** Drops the request unless it was made for `tabId`, which a switch to another tab leaves unanswered. */
export function cancelStepHeadingFocusExceptForTab(tabId: string): void {
  if (pending && pending.tabId !== tabId) {
    pending = null;
  }
}

/** Focuses the heading when this reader shows the step a navigation asked for, then settles the request. */
export function focusRequestedStepHeading(
  rootRef: { readonly current: ParentNode | null },
  contentUrl: string,
  readerId: string | undefined
): void {
  const request = pending;
  if (!request || request.tabId !== readerId || !sameStep(request.url, contentUrl)) {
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
