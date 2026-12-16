import { getActiveExperiments } from './active-experiments';
import { setAutoOpenGuideEnrollment } from './auto-open-guide/state';

it('enriches from a current enrollment without evaluating flags', () => {
  let current = true;
  expect(getActiveExperiments()).toEqual([]);
  setAutoOpenGuideEnrollment({ variant: 'control', experiences: [], isCurrent: () => current });
  expect(getActiveExperiments()).toEqual([
    { flag: 'pathfinder.onboarding-exploring-auto-open-experiment', variant: 'control' },
  ]);
  current = false;
  expect(getActiveExperiments()).toEqual([]);
  setAutoOpenGuideEnrollment(null);
});
