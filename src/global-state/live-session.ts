let isActive: () => boolean = () => false;

/**
 * Lets code outside the sidebar's React tree ask whether a live session is running.
 * The session belongs to the sidebar's `SessionProvider`, so closing the sidebar ends it.
 * Returns the cleanup.
 */
export function trackLiveSession(check: () => boolean): () => void {
  isActive = check;
  return () => {
    if (isActive === check) {
      isActive = () => false;
    }
  };
}

export function isLiveSessionActive(): boolean {
  return isActive();
}
