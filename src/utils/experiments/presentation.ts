export interface Presentation {
  isCurrent: () => boolean;
  commit: () => boolean;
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
    let reservation: string | undefined;
    try {
      const previous = localStorage.getItem(key);
      const busy = !navigator.locks && Number(previous?.split(':')[0]) > Date.now();
      if (!busy && previous !== 'true' && previous !== 'control') {
        // A browser without Web Locks can recover an abandoned reservation after a minute.
        const token = `${Date.now() + 60_000}:${crypto.getRandomValues(new Uint32Array(2)).join('-')}`;
        localStorage.setItem(key, token);
        reservation = token;
      }
    } catch {
      // Suppress intrusive UI when storage is blocked.
    }
    if (!reservation) {
      ready();
      return;
    }
    let finished = false;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const isCurrent = () => {
      try {
        return !finished && localStorage.getItem(key) === reservation;
      } catch {
        return false;
      }
    };
    const finish = (commit: boolean) => {
      if (finished) {
        return false;
      }
      try {
        if (!isCurrent()) {
          return false;
        }
        if (commit) {
          localStorage.setItem(key, 'true');
        } else {
          localStorage.removeItem(key);
        }
        return true;
      } catch {
        return false;
      } finally {
        finished = true;
        release();
      }
    };
    const cancel = () => {
      finish(false);
    };
    cancelClaim = cancel;
    ready({ isCurrent, commit: () => finish(true), cancel });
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
