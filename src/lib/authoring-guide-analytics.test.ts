import { reportAuthoringGuideOpened, type AuthoringGuideOpenSource } from './authoring-guide-analytics';
import { reportAppInteraction, UserInteraction } from './analytics';
import { getFeatureFlagValue } from '../utils/openfeature';

jest.mock('./analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { AuthoringGuideOpened: 'authoring_guide_opened' },
}));
jest.mock('../utils/openfeature', () => ({ getFeatureFlagValue: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getFeatureFlagValue).mockReturnValue(true);
});

it.each<AuthoringGuideOpenSource>(['empty_editor', 'editor_menu', 'recommender', 'direct_link'])(
  'reports only the fixed lesson identity and bounded source (%s)',
  (source) => {
    reportAuthoringGuideOpened('bundled:create-your-first-guide/content.json#private-fragment', source);
    expect(reportAppInteraction).toHaveBeenCalledTimes(1);
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.AuthoringGuideOpened, {
      guide_id: 'create-your-first-guide',
      guide_source: 'bundled',
      source,
    });
  }
);

it('does not report a disabled lesson', () => {
  jest.mocked(getFeatureFlagValue).mockReturnValue(false);
  reportAuthoringGuideOpened('bundled:create-your-first-guide', 'direct_link');
  expect(reportAppInteraction).not.toHaveBeenCalled();
});

it.each([
  'bundled:welcome-to-grafana',
  'backend-guide:create-your-first-guide',
  'block-editor://preview/create-your-first-guide',
])('does not report other content or editor previews (%s)', (url) => {
  reportAuthoringGuideOpened(url, 'direct_link');
  expect(reportAppInteraction).not.toHaveBeenCalled();
  expect(getFeatureFlagValue).not.toHaveBeenCalled();
});
