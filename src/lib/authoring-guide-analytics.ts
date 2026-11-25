import { AUTHORING_GUIDE_ID } from '../constants/authoring-guide';
import { isAuthoringGuideAvailable, isAuthoringGuideReference } from '../utils/authoring-guide-enablement';
import { reportAppInteraction, UserInteraction } from './analytics';

export type AuthoringGuideOpenSource = 'empty_editor' | 'editor_menu' | 'recommender' | 'direct_link';

export function reportAuthoringGuideOpened(url: string, source: AuthoringGuideOpenSource): void {
  if (!isAuthoringGuideReference(url) || !isAuthoringGuideAvailable(url)) {
    return;
  }
  reportAppInteraction(UserInteraction.AuthoringGuideOpened, {
    guide_id: AUTHORING_GUIDE_ID,
    guide_source: 'bundled',
    source,
  });
}
