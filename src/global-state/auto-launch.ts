import type { ReaderPosition } from '../types/cross-tab.types';
import { createLatchedBroadcast } from '../lib/latched-broadcast';

// Detail payload of an auto-launch-tutorial request, consumed by the panel
// surfaces via `useAutoLaunchTutorial`. `type` and `source` are untyped here —
// they arrive from producers and are narrowed inside the hook.
export interface AutoLaunchTutorialDetail {
  url: string;
  title: string;
  type?: string;
  source?: string;
}

// Shared channel carrying auto-launch-tutorial requests from producers (the
// auto-open guide experiment, the ?doc= deep-link handler, navigate actions)
// to whichever panel surface is active. It latches so a request
// emitted before the lazy-loaded panel has attached its listener is still
// delivered once the listener mounts.
export const autoLaunchChannel = createLatchedBroadcast<AutoLaunchTutorialDetail>({ ttlMs: 30_000 });

// The auto-open guide experiment and the configured "Auto-launch tutorial URL"
// guide can both be eligible on the same mount, and a second delivery moments
// after the first would replace the guide the user just saw. Producers yield
// inside this window; a later launch (the experiment offering again after a
// navigation) is still allowed.
const AUTO_LAUNCH_DEBOUNCE_MS = 2000;

let autoLaunchDeliveredAt = 0;

export const hasRecentAutoLaunch = (windowMs: number = AUTO_LAUNCH_DEBOUNCE_MS): boolean =>
  autoLaunchDeliveredAt > 0 && Date.now() - autoLaunchDeliveredAt < windowMs;

export const markAutoLaunchDelivered = (): void => {
  autoLaunchDeliveredAt = Date.now();
};

/** Test seam: a fresh page load starts with no delivery. */
export const resetAutoLaunchDelivered = (): void => {
  autoLaunchDeliveredAt = 0;
};

// The configured "Auto-launch tutorial URL" guide opens at most once per
// session, but the experiment resolves its enrollment asynchronously and can
// otherwise deliver a second guide after the administrator's has opened.
let configGuideLaunched = false;

export const hasConfigGuideLaunched = (): boolean => configGuideLaunched;

export const markConfigGuideLaunched = (): void => {
  configGuideLaunched = true;
};

/** Test seam. */
export const resetConfigGuideLaunched = (): void => {
  configGuideLaunched = false;
};

export const readerReturnChannel = createLatchedBroadcast<ReaderPosition>();
