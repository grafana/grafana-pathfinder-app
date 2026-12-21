import { firstValueFrom } from 'rxjs';
import { getBackendSrv } from '@grafana/runtime';
import { isPrivateGuideContentUrl } from '../security';
import { backendRoute, expectsSdkBackend, recoverSdkBackend } from './backend-routes';

export interface PrivateGuideEntry {
  id: string;
  title: string;
  source: 'private-cdn';
}

export async function fetchPrivateGuideCatalogue(): Promise<PrivateGuideEntry[]> {
  if (!expectsSdkBackend() || !(await recoverSdkBackend())) {
    return [];
  }
  const { data } = await firstValueFrom(
    getBackendSrv().fetch<{ entries: PrivateGuideEntry[] }>({
      url: backendRoute('private-guide-catalogue'),
      showErrorAlert: false,
    })
  );
  if (!Array.isArray(data?.entries)) {
    throw new Error('Invalid private guide catalogue');
  }
  return data.entries.filter(
    (entry) =>
      entry?.source === 'private-cdn' &&
      typeof entry.id === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,127}$/.test(entry.id) &&
      typeof entry.title === 'string' &&
      entry.title.length > 0
  );
}

export async function signPrivateGuide(guide: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(guide) || !(await recoverSdkBackend())) {
    throw new Error('Private guide unavailable');
  }
  const { data } = await firstValueFrom(
    getBackendSrv().fetch<{ url: string; expiresAt: number }>({
      url: backendRoute('private-guide-sign'),
      method: 'POST',
      data: { guide },
      showErrorAlert: false,
    })
  );
  if (
    typeof data?.url !== 'string' ||
    !isPrivateGuideContentUrl(data.url) ||
    typeof data.expiresAt !== 'number' ||
    !Number.isFinite(data.expiresAt)
  ) {
    throw new Error('Invalid private guide URL');
  }
  return data.url;
}
