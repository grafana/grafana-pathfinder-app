export interface Presentation {
  isCurrent: () => boolean;
  commit: () => boolean;
  cancel: () => void;
}

// Hold the lock until the surface acknowledges delivery or the request is cancelled.
export function reservePresentation(key: string, ready: (claim?: Presentation) => void): () => void {
  let cancelled = false;
  const present = (claim?: Presentation) => {
    if (cancelled) {
      return;
    }
    try {
      ready(claim);
    } catch {
      claim?.cancel();
    }
  };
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
      present();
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
    present({ isCurrent, commit: () => finish(true), cancel });
    return done;
  };
  let cancelClaim = () => {};
  if (navigator.locks) {
    void navigator.locks
      .request(key, { ifAvailable: true }, (lock) => {
        if (lock) {
          return acquire();
        }
        present();
        return undefined;
      })
      .catch(() => {
        cancelClaim();
        present();
      });
  } else {
    acquire();
  }
  return () => {
    cancelled = true;
    cancelClaim();
  };
}

export function createExposureGuard() {
  const reported = new Map<string, string>();
  return (key: string, exposureId: string) => {
    if (reported.get(key) === exposureId) {
      return false;
    }
    reported.set(key, exposureId);
    try {
      if (sessionStorage.getItem(key) === exposureId) {
        return false;
      }
      sessionStorage.setItem(key, exposureId);
    } catch {
      // Blocked storage limits deduplication to this page.
    }
    return true;
  };
}
