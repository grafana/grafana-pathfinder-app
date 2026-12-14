import { getFeatureFlagValue } from './openfeature';
import { isAuthoringGuideAvailable } from './authoring-guide-enablement';

jest.mock('./openfeature', () => ({ getFeatureFlagValue: jest.fn() }));
const flag = jest.mocked(getFeatureFlagValue);

beforeEach(() => {
  flag.mockReset();
  flag.mockImplementation((_name, fallback) => fallback);
});

it.each([
  'create-your-first-guide',
  'bundled:create-your-first-guide',
  'bundled:create-your-first-guide/content.json',
  'bundled:create-your-first-guide/content.es-ES.json',
  'bundled:create-your-first-guide#pf-pr-test',
])('keeps the authoring lesson dark by default (%s)', (reference) => {
  expect(isAuthoringGuideAvailable(reference)).toBe(false);
  expect(flag).toHaveBeenCalledWith('pathfinder.authoring-guide', false);
  flag.mockReturnValue(true);
  expect(isAuthoringGuideAvailable(reference)).toBe(true);
  flag.mockReturnValue(false);
  expect(isAuthoringGuideAvailable(reference)).toBe(false);
});

it.each([
  'bundled:welcome-to-grafana',
  'bundled:welcome-to-grafana/content.json',
  'bundled:create-your-first-guide-extra',
  'backend-guide:create-your-first-guide',
  'block-editor://preview/create-your-first-guide',
])('does not gate ordinary guides or authored previews (%s)', (reference) => {
  expect(isAuthoringGuideAvailable(reference)).toBe(true);
  expect(flag).not.toHaveBeenCalled();
});
