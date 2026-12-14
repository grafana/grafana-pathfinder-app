import { useEffect, useSyncExternalStore } from 'react';
import { canProbeSdkBackend, recoverSdkBackend, subscribeSdkBackend, usesSdkBackend } from '../lib/backend-routes';

export function useSdkBackendAvailable(): boolean {
  const available = useSyncExternalStore(subscribeSdkBackend, usesSdkBackend);

  useEffect(() => {
    if (available || !canProbeSdkBackend()) {
      return;
    }

    const refresh = () => {
      void recoverSdkBackend();
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [available]);

  return available;
}
