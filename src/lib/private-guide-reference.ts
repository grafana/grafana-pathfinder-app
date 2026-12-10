export function privateGuideIdFromReference(reference: string): string | undefined {
  try {
    const url = new URL(reference);
    if (
      url.protocol !== 'private-cdn:' ||
      url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.href !== reference ||
      !/^[a-z0-9][a-z0-9-]{0,127}$/.test(url.pathname)
    ) {
      return undefined;
    }
    return url.pathname;
  } catch {
    return undefined;
  }
}
