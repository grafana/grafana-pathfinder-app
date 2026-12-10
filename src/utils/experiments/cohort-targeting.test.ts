import { createExperimentCohortGate, isExperimentTargeting } from './cohort-targeting';

let mockMemberships = new Set<string>();
const mockRefresh = jest.fn();
const mockDispose = jest.fn();
const mockCreate = jest.fn(() => ({
  has: (cohort: string) => mockMemberships.has(cohort),
  refresh: mockRefresh,
  dispose: mockDispose,
}));
jest.mock('./cohort-membership', () => ({ createCohortMembershipReader: () => mockCreate() }));

beforeEach(() => {
  jest.clearAllMocks();
  mockMemberships = new Set(['billing']);
});
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};

it.each([{}, { cohorts: [] }])('does not look up membership for %j', async (value) => {
  const gate = createExperimentCohortGate(value, jest.fn());
  expect(gate.isEligible()).toBe(true);
  gate.refresh();
  await settle();
  expect(mockCreate).not.toHaveBeenCalled();
  gate.dispose();
});

it.each([
  null,
  [],
  { cohorts: undefined },
  { cohorts: null },
  { cohorts: 'billing' },
  { cohort: 'billing' },
  { cohorts: [12] },
  { cohorts: [''] },
  { cohorts: [' '] },
])('rejects malformed targeting %j', (value) => {
  expect(isExperimentTargeting(value)).toBe(false);
});

it('waits for a reader, matches any cohort, and accepts duplicates', async () => {
  const changed = jest.fn();
  const gate = createExperimentCohortGate({ cohorts: ['other', 'billing', 'billing'] }, changed);
  expect(gate.isEligible()).toBe(false);
  gate.refresh();
  gate.refresh();
  await settle();
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(gate.isEligible()).toBe(true);
  mockMemberships.clear();
  expect(gate.isEligible()).toBe(false);
  gate.dispose();
  expect(mockDispose).toHaveBeenCalledTimes(1);
});

it('does not create a reader after disposal during lazy loading', async () => {
  const gate = createExperimentCohortGate({ cohorts: ['billing'] }, jest.fn());
  gate.refresh();
  gate.dispose();
  await settle();
  expect(mockCreate).not.toHaveBeenCalled();
  expect(gate.isEligible()).toBe(false);
});
