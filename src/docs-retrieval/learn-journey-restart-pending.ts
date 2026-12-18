import { learnJourneyRecordKey } from './learn-journey-record';

// One restart per journey however many surfaces offer it; the panel mode can change while one is running.
const pendingRestarts = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

/** Runs the restart, or joins the one already running for this journey. */
export function trackLearnJourneyRestart(journeyUrl: string, run: () => Promise<void>): Promise<void> {
  const key = learnJourneyRecordKey(journeyUrl);
  const running = pendingRestarts.get(key);
  if (running) {
    return running;
  }
  const restart = run().finally(() => {
    pendingRestarts.delete(key);
    notify();
  });
  pendingRestarts.set(key, restart);
  notify();
  return restart;
}

export function isLearnJourneyRestarting(journeyUrl: string): boolean {
  return pendingRestarts.has(learnJourneyRecordKey(journeyUrl));
}

export function subscribeLearnJourneyRestarting(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
