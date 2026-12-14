import type { QualityHints } from './quality-hints';

type TextField = 'message' | 'steer';

export type FeedbackGroup<T, K extends TextField> = { code: string } & Record<K, string> & {
    locations: Array<Omit<T, 'code' | K>>;
  };

/**
 * Merges items that share a `code` and the same guidance text into one group listing where each applies,
 * so a steer that repeats across dozens of blocks is sent once. Groups follow first occurrence, locations original order;
 * an item with nothing beyond code and text (a guide-wide hint) adds no location.
 */
export function groupFeedback<K extends TextField, T extends { code: string } & Record<K, string>>(
  items: readonly T[],
  textField: K
): Array<FeedbackGroup<T, K>> {
  const groups = new Map<string, FeedbackGroup<T, K>>();
  for (const item of items) {
    const { code, [textField]: text, ...rest } = item;
    const location = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
    const key = JSON.stringify([code, text]);
    const group = groups.get(key) ?? ({ code, [textField]: text, locations: [] } as unknown as FeedbackGroup<T, K>);
    if (Object.keys(location).length > 0) {
      group.locations.push(location as Omit<T, 'code' | K>);
    }
    groups.set(key, group);
  }
  return [...groups.values()];
}

export const groupQualityHints = ({ guide, blocks }: QualityHints) => ({
  guide: groupFeedback(guide, 'steer'),
  blocks: groupFeedback(blocks, 'steer'),
});
