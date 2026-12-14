import { useEffect, useSyncExternalStore } from 'react';
import {
  canProbeSdkBackend,
  recoverSdkBackend,
  SDK_BACKEND_RETRY_DELAY_MS,
  subscribeSdkBackend,
  usesSdkBackend,
} from '../lib/backend-routes';

export function useSdkBackendAvailable(): boolean {
  const available = useSyncExternalStore(subscribeSdkBackend, usesSdkBackend);

  useEffect(() => {
    if (available || !canProbeSdkBackend()) {
      return;
    }

    let active = true;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      if (!active || pending) {
        return;
      }
      clearTimeout(timer);
      pending = true;
      const recovered = await recoverSdkBackend();
      pending = false;
      if (active && !recovered && canProbeSdkBackend()) {
        timer = setTimeout(() => void refresh(), SDK_BACKEND_RETRY_DELAY_MS);
      }
    };

    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [available]);

  return available;
}
