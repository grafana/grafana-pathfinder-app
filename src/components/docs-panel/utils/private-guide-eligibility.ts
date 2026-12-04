import { LOCAL_BUNDLED_GUIDE_IDS } from '../../../constants/local-bundled-guides';
import type { LearningJourneyTab } from '../../../types/content-panel.types';
import { parseUrlSafely } from '../../../security/url-validator';
import { classifyDocsUrl, hasJourneyFamilySegment } from '../../../lib/docs-url-family';

const BUNDLED_PREFIX = 'bundled:';

function isPublicGuideUrl(value: string): boolean {
  if (value.startsWith(BUNDLED_PREFIX)) {
    return !LOCAL_BUNDLED_GUIDE_IDS.has(value.slice(BUNDLED_PREFIX.length));
  }
  const url = parseUrlSafely(value);
  return Boolean(
    url && (url.protocol === 'https:' || url.protocol === 'http:') && !hasJourneyFamilySegment(classifyDocsUrl(url))
  );
}

export function canCopyPublicGuide(tab: LearningJourneyTab | null | undefined, isAdmin: boolean): boolean {
  if (!isAdmin || !tab || tab.isLoading || tab.error || !tab.content?.isNativeJson) {
    return false;
  }
  if (
    (tab.type !== 'docs' && tab.type !== 'interactive') ||
    tab.pathContext ||
    tab.content.type === 'learning-journey' ||
    tab.content.metadata.learningJourney ||
    tab.packageInfo?.resolvedMilestones?.length
  ) {
    return false;
  }
  const manifests = [tab.packageInfo?.packageManifest, tab.content.metadata.packageManifest];
  if (
    manifests.some(
      (manifest) =>
        (manifest?.type !== undefined && manifest.type !== 'guide') ||
        manifest?.milestones !== undefined ||
        manifest?.repository === 'app-platform'
    ) ||
    tab.packageInfo?.repository === 'app-platform' ||
    tab.content.metadata.repository === 'app-platform'
  ) {
    return false;
  }
  const urls = [tab.baseUrl, tab.currentUrl, tab.content.url];
  if (urls.some((url) => url.startsWith('private-cdn:'))) {
    return false;
  }
  return urls.every(isPublicGuideUrl);
}
