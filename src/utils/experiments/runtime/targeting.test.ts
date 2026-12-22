import { ProviderEvents, type Client } from '@openfeature/web-sdk';
import { readExperimentTarget } from './targeting';

jest.mock('../../openfeature', () => ({ warnExperimentRejection: jest.fn() }));

it('stops on changed targeting and ignores unrelated provider refreshes', () => {
  const handlers = new Map<string, () => void>();
  const getObjectValue = jest.fn().mockReturnValue({ variant: 'treatment', cohorts: ['old'] });
  const client = {
    getObjectValue,
    addHandler: (event: string, fn: () => void) => handlers.set(event, fn),
    removeHandler: (event: string) => handlers.delete(event),
  } as unknown as Client;
  const validate = (value: unknown): value is { variant: string } =>
    !!value && typeof value === 'object' && 'variant' in value;
  const target = readExperimentTarget(client, 'pathfinder.cohort-help-button-nudge-experiment', validate)!;
  expect(target.validateAssignment({ variant: 'control' })).toBe(false);
  const stop = jest.fn();
  const unsubscribe = target.watch(stop);
  handlers.get(ProviderEvents.Ready)!();
  expect(stop).not.toHaveBeenCalled();
  getObjectValue.mockReturnValue({ variant: 'treatment', cohorts: ['new'] });
  handlers.get(ProviderEvents.ConfigurationChanged)!();
  expect(stop).toHaveBeenCalledTimes(1);
  getObjectValue.mockReturnValue({ variant: 'excluded' });
  handlers.get(ProviderEvents.ConfigurationChanged)!();
  expect(stop).toHaveBeenCalledTimes(2);
  unsubscribe();
  expect(handlers.size).toBe(0);
});
