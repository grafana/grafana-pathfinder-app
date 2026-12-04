import { GuidedHandler } from './guided-handler';
import { InteractiveStateManager } from '../interactive-state-manager';
import { NavigationManager } from '../navigation-manager';
import { querySelectorAllEnhanced } from '../../lib/dom';
import { logger } from '../../lib/logging';
import { pushFaroError, pushFaroLog } from '../../lib/telemetry/bridge';
import { getActiveTabUrl, resetContentKeyForTests, setActiveTabUrl } from '../../global-state/content-key';
import { substituteVariables } from '../../utils/variable-substitution';

jest.mock('../interactive-state-manager');
jest.mock('../navigation-manager');
jest.mock('../../lib/telemetry/bridge', () => ({
  pushFaroError: jest.fn(),
  pushFaroLog: jest.fn(),
  pushFaroUserAction: jest.fn(),
  registerTelemetryBridge: jest.fn(),
}));
jest.mock('../../lib/dom', () => ({
  querySelectorAllEnhanced: jest.fn(),
  findButtonByText: jest.fn(() => []),
  isElementVisible: jest.fn(() => true),
  resolveSelector: jest.fn((selector: string) => selector),
}));

const serialize = (value: unknown) =>
  JSON.stringify(value, (_key, entry) =>
    entry instanceof Error
      ? { name: entry.name, message: entry.message, stack: entry.stack, cause: entry.cause }
      : entry
  );

describe('private guided action diagnostics', () => {
  afterEach(() => {
    resetContentKeyForTests();
    document.body.replaceChildren();
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it.each(['missing', 'ambiguous'] as const)(
    'does not expose a substituted choice after a tab switch: %s',
    async (kind) => {
      jest.useFakeTimers();
      const errorOutput = jest.spyOn(console, 'error').mockImplementation();
      const warnOutput = jest.spyOn(console, 'warn').mockImplementation();
      const errorBranch = jest.spyOn(logger, 'error');
      const warnBranch = jest.spyOn(logger, 'warn');
      const marker = 'synthetic-private-choice';
      const refTarget = substituteVariables('[data-choice="{{choice}}"]', { choice: marker });
      const navigation = new NavigationManager() as jest.Mocked<NavigationManager>;
      navigation.ensureNavigationOpen.mockRejectedValue(new Error(marker));
      const handler = new GuidedHandler(new InteractiveStateManager(), navigation, async () => {});
      if (kind === 'ambiguous') {
        for (let index = 0; index < 2; index++) {
          const button = document.createElement('button');
          button.dataset.choice = marker;
          document.body.appendChild(button);
        }
      }
      jest.mocked(querySelectorAllEnhanced).mockImplementation((selector) => {
        expect(getActiveTabUrl()).toBe('bundled:public-guide');
        expect(selector).toBe(refTarget);
        if (kind === 'missing') {
          jest.advanceTimersByTime(51);
        }
        return {
          elements: Array.from(document.querySelectorAll<HTMLElement>(selector)),
          usedFallback: false,
          originalSelector: selector,
        };
      });

      setActiveTabUrl('private-cdn:builders-observability-foundations');
      const action = handler.executeGuidedStep({ targetAction: 'button', refTarget }, 0, 1, 50);
      setActiveTabUrl('bundled:public-guide');
      try {
        await jest.advanceTimersByTimeAsync(100);
        expect(await action).toBe('error');
        expect(querySelectorAllEnhanced).toHaveBeenCalled();
        if (kind === 'missing') {
          expect(errorBranch).toHaveBeenCalledWith(expect.stringContaining('Element not found'), expect.any(Object));
        } else {
          expect(warnBranch).toHaveBeenCalledWith(expect.stringContaining('Multiple buttons found'));
          expect(errorBranch).toHaveBeenCalledWith('Guided setup failed', { error: expect.any(Error) });
        }
        const output = () =>
          serialize([
            errorOutput.mock.calls,
            warnOutput.mock.calls,
            jest.mocked(pushFaroError).mock.calls,
            jest.mocked(pushFaroLog).mock.calls,
          ]);
        expect(output()).not.toContain(marker);

        logger.error('safe control', new Error('safe-control-error'), { context: 'safe-control-context' });
        logger.warn('safe-control-warning');
        expect(serialize(errorOutput.mock.calls)).toContain('safe-control-error');
        expect(serialize(jest.mocked(pushFaroError).mock.calls)).toContain('safe-control-context');
        expect(serialize(warnOutput.mock.calls)).toContain('safe-control-warning');
        expect(serialize(jest.mocked(pushFaroLog).mock.calls)).toContain('safe-control-warning');
      } finally {
        handler.cancel();
      }
    }
  );
});
