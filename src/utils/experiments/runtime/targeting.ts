import { ProviderEvents, type Client } from '@openfeature/web-sdk';
import { warnExperimentRejection, type FeatureFlagName } from '../../openfeature';

export function readExperimentTarget<T extends { variant: string }>(
  client: Client,
  flagKey: FeatureFlagName,
  validate: (value: unknown) => value is T
) {
  try {
    const value: unknown = client.getObjectValue(flagKey, { variant: 'excluded' });
    if (!validate(value)) {
      warnExperimentRejection('remote', flagKey, value);
      return null;
    }
    if (value.variant === 'excluded') {
      return null;
    }
    const initial = JSON.stringify(value);
    return {
      value,
      validateAssignment: (candidate: unknown): candidate is T =>
        validate(candidate) && candidate.variant === value.variant,
      // A changed audience or arm requires a fresh bootstrap before the next exposure.
      watch(stop: () => void) {
        const check = () => {
          try {
            if (JSON.stringify(client.getObjectValue(flagKey, { variant: 'excluded' })) === initial) {
              return;
            }
          } catch {
            // Unavailable targeting must revoke the previous assignment.
          }
          stop();
        };
        client.addHandler(ProviderEvents.ConfigurationChanged, check);
        client.addHandler(ProviderEvents.Ready, check);
        return () => {
          client.removeHandler(ProviderEvents.ConfigurationChanged, check);
          client.removeHandler(ProviderEvents.Ready, check);
        };
      },
    };
  } catch {
    return null;
  }
}
