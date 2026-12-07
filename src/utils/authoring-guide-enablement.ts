import { AUTHORING_GUIDE_FLAG, AUTHORING_GUIDE_ID, AUTHORING_GUIDE_URI } from '../constants/authoring-guide';
import { getFeatureFlagValue } from './openfeature';

export function isAuthoringGuideReference(reference: string): boolean {
  const guideReference = reference.split(/[?#]/, 1)[0] ?? reference;
  return (
    guideReference === AUTHORING_GUIDE_ID ||
    guideReference === AUTHORING_GUIDE_URI ||
    guideReference.startsWith(`${AUTHORING_GUIDE_URI}/`)
  );
}

export function isAuthoringGuideAvailable(reference: string): boolean {
  return !isAuthoringGuideReference(reference) || getFeatureFlagValue(AUTHORING_GUIDE_FLAG, false);
}
