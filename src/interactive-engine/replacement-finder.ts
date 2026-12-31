const IDENTIFYING_ATTRIBUTES = ['id', 'data-testid', 'aria-label', 'name', 'href'];

function looksSame(a: HTMLElement, b: HTMLElement): boolean {
  return (
    a.tagName === b.tagName &&
    a.textContent?.trim() === b.textContent?.trim() &&
    IDENTIFYING_ATTRIBUTES.every((name) => a.getAttribute(name) === b.getAttribute(name))
  );
}

/**
 * Finds the element that Grafana rendered in place of a highlighted one.
 *
 * A selector can match several elements, and pointing at the wrong one is worse than pointing at
 * none. So unless the target was the only match, its replacement has to look the same as it did, and
 * an element that was already there next to the target is never used.
 */
export function createReplacementFinder(
  target: HTMLElement,
  findMatches: () => HTMLElement[]
): (previous: HTMLElement) => HTMLElement | null {
  const others = findMatches().filter((element) => element !== target);
  const hadTwin = others.some((element) => looksSame(element, target));

  return (previous) => {
    const candidates = findMatches().filter((element) => !others.includes(element));
    if (others.length === 0 && candidates.length === 1) {
      return candidates[0]!;
    }
    if (hadTwin) {
      return null;
    }
    const alike = candidates.filter((element) => looksSame(element, previous));
    return alike.length === 1 ? alike[0]! : null;
  };
}
