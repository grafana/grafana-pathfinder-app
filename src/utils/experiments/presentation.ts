export interface Presentation {
  commit: (value?: 'true' | 'control') => boolean;
  cancel: () => void;
}

// Hold the lock until the surface acknowledges delivery or the request is cancelled.
export function reservePresentation(key: string, ready: (claim?: Presentation) => void): () => void {
  let cancelled = false;
  let release = () => {};
  const acquire = () => {
    if (cancelled) {
      return;
    }
    let reserved = false;
    try {
      const previous = localStorage.getItem(key);
      const busy = !navigator.locks && Number(previous) > Date.now();
      if (!busy && previous !== 'true' && previous !== 'control') {
        // A browser without Web Locks can recover an abandoned reservation after a minute.
        localStorage.setItem(key, String(Date.now() + 60_000));
        reserved = true;
      }
    } catch {
      // Suppress intrusive UI when storage is blocked.
    }
    if (!reserved) {
      ready();
      return;
    }
    let finished = false;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finish = (value?: string) => {
      if (finished) {
        return false;
      }
      finished = true;
      try {
        if (value) {
          localStorage.setItem(key, value);
        } else {
          localStorage.removeItem(key);
        }
        return true;
      } catch {
        return false;
      } finally {
        release();
      }
    };
    const cancel = () => {
      finish();
    };
    cancelClaim = cancel;
    ready({ commit: (value = 'true') => finish(value), cancel });
    return done;
  };
  let cancelClaim = () => {};
  if (navigator.locks) {
    void navigator.locks
      .request(key, { ifAvailable: true }, (lock) => {
        if (lock) {
          return acquire();
        }
        if (!cancelled) {
          ready();
        }
        return undefined;
      })
      .catch(() => {
        cancelClaim();
        if (!cancelled) {
          ready();
        }
      });
  } else {
    acquire();
  }
  return () => {
    cancelled = true;
    cancelClaim();
  };
}
