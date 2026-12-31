import type { CombinedPanelState } from '../../types/content-panel.types';

export function findRestoredTab(
  { tabs, activeTabId }: Pick<CombinedPanelState, 'tabs' | 'activeTabId'>,
  url: string,
  isJourney: boolean
) {
  const matches = tabs.filter(
    (tab) =>
      (tab.currentUrl === url || tab.baseUrl === url) &&
      // A flat docs tab has no milestone toolbar, so a journey link cannot reuse it.
      !(isJourney && tab.type === 'docs')
  );
  return matches.find((tab) => tab.id === activeTabId) ?? matches[0];
}
