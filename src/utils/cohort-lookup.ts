import { hashString } from '../lib/hash.util';

// Undefined means the answer is unknown (lookup disabled, failed or abandoned), never "no cohorts".
export async function lookupCohorts(
  base: URL,
  email: string,
  signal: AbortSignal,
  shouldContinue: () => boolean = () => true
): Promise<ReadonlySet<string> | undefined> {
  const emailHash = await hashString(email);
  if (!shouldContinue() || signal.aborted) {
    return undefined;
  }
  const endpoint = new URL('api/v1/cohorts', `${base.origin}${base.pathname.replace(/\/$/, '')}/`);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email_hash: emailHash }),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if (!response.ok) {
    return undefined;
  }
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !('cohorts' in payload)) {
    return undefined;
  }
  const { cohorts } = payload;
  if (!Array.isArray(cohorts) || !cohorts.every((cohort) => typeof cohort === 'string')) {
    return undefined;
  }
  return new Set(cohorts);
}
