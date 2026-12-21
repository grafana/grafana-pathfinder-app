export function carryOverUnownedFields<T extends object>(
  existing: T | null | undefined,
  owned: ReadonlyArray<keyof T>
): Partial<T> {
  if (!existing) {
    return {};
  }
  const carried = { ...existing } as Record<string, unknown>;
  for (const field of owned) {
    delete carried[field as string];
  }
  return carried as Partial<T>;
}
