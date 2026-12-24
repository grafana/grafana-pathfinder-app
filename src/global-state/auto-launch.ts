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

// One auto-launch per page load: the auto-open guide experiment and the
// configured "Auto-launch tutorial URL" guide can both be eligible on the same
// mount, and a second delivery would replace the first guide the user just saw.
let autoLaunchDelivered = false;

export const hasAutoLaunchDelivered = (): boolean => autoLaunchDelivered;

export const markAutoLaunchDelivered = (): void => {
  autoLaunchDelivered = true;
};

/** Test seam: a fresh page load starts with no delivery. */
export const resetAutoLaunchDelivered = (): void => {
  autoLaunchDelivered = false;
};

export const readerReturnChannel = createLatchedBroadcast<ReaderPosition>();
