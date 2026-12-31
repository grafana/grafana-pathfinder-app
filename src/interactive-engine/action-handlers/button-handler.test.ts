import { ButtonHandler } from './button-handler';
import { InteractiveStateManager } from '../interactive-state-manager';
import { NavigationManager } from '../navigation-manager';
import { InteractiveElementData } from '../../types/interactive.types';
import * as elementValidator from '../../lib/dom';

jest.mock('../../lib/dom');
jest.mock('../interactive-state-manager');
jest.mock('../navigation-manager');
jest.mock('../../lib/dom/selector-retry', () => ({
  resolveWithRetry: jest.fn().mockResolvedValue(null),
}));

const { resolveWithRetry } = require('../../lib/dom/selector-retry') as {
  resolveWithRetry: jest.Mock;
};

const makeResolved = (buttons: HTMLElement[]) => ({
  element: buttons[0]!,
  elements: buttons,
  resolvedSelector: '#mock',
  usedFallback: false,
  retryCount: 0,
});

const mockStateManager = {
  setState: jest.fn(),
  handleError: jest.fn(),
} as unknown as InteractiveStateManager;

const mockNavigationManager = {
  ensureNavigationOpen: jest.fn(),
  ensureElementVisible: jest.fn(),
  highlight: jest.fn(),
  highlightWithComment: jest.fn(),
  clearAllHighlights: jest.fn(),
} as unknown as NavigationManager;

const mockWaitForReactUpdates = jest.fn().mockResolvedValue(undefined);

const mockIsElementVisible = elementValidator.isElementVisible as jest.MockedFunction<
  typeof elementValidator.isElementVisible
>;

const mockDescribeElement = elementValidator.describeElement as jest.MockedFunction<
  typeof elementValidator.describeElement
>;

const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});

describe('ButtonHandler', () => {
  let buttonHandler: ButtonHandler;
  let mockButtons: HTMLButtonElement[];

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsElementVisible.mockReturnValue(true);
    mockDescribeElement.mockReturnValue('button');

    mockButtons = [
      { click: jest.fn() } as unknown as HTMLButtonElement,
      { click: jest.fn() } as unknown as HTMLButtonElement,
    ];

    resolveWithRetry.mockResolvedValue(makeResolved(mockButtons));

    buttonHandler = new ButtonHandler(mockStateManager, mockNavigationManager, mockWaitForReactUpdates);
  });

  describe('execute', () => {
    const mockData: InteractiveElementData = {
      refTarget: 'test-button',
      targetAction: 'button',
      targetValue: 'test-value',
      requirements: 'test-requirements',
      tagName: 'button',
      textContent: 'Test Button',
      timestamp: Date.now(),
    };

    it('should handle show mode correctly', async () => {
      await buttonHandler.execute(mockData, false);

      expect(mockStateManager.setState).toHaveBeenCalledWith(mockData, 'running');
      expect(resolveWithRetry).toHaveBeenCalledWith('test-button', 'button', {
        signal: undefined,
        lazyRender: undefined,
        scrollContainer: undefined,
      });
      expect(mockNavigationManager.ensureNavigationOpen).toHaveBeenCalledWith(mockButtons[0]!);
      expect(mockNavigationManager.ensureElementVisible).toHaveBeenCalledWith(mockButtons[0]!);
      expect(mockNavigationManager.highlightWithComment).toHaveBeenCalledWith(
        mockButtons[0]!,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        expect.objectContaining({ findTargets: expect.any(Function) })
      );
      expect(mockWaitForReactUpdates).not.toHaveBeenCalled();
    });

    it('should handle do mode correctly', async () => {
      await buttonHandler.execute(mockData, true);

      expect(mockStateManager.setState).toHaveBeenCalledWith(mockData, 'running');
      expect(resolveWithRetry).toHaveBeenCalledWith('test-button', 'button', {
        signal: undefined,
        lazyRender: undefined,
        scrollContainer: undefined,
      });
      expect(mockNavigationManager.ensureNavigationOpen).toHaveBeenCalledWith(mockButtons[0]!);
      expect(mockNavigationManager.ensureElementVisible).toHaveBeenCalledWith(mockButtons[0]!);
      expect(mockButtons[0]!.click).toHaveBeenCalled();
      expect(mockWaitForReactUpdates).toHaveBeenCalled();
      expect(mockStateManager.setState).toHaveBeenCalledWith(mockData, 'completed');
    });

    it('does not complete when the button is missing', async () => {
      resolveWithRetry.mockResolvedValue(null);
      const data: InteractiveElementData = { ...mockData };

      await buttonHandler.execute(data, true);

      expect(mockStateManager.setState).not.toHaveBeenCalledWith(data, 'completed');
      expect(mockStateManager.setState).not.toHaveBeenCalledWith(data, 'completed');
    });

    it('does not set completionSuppressed when a button is found (regression guard)', async () => {
      const data: InteractiveElementData = { ...mockData };

      await buttonHandler.execute(data, true);

      expect(mockStateManager.setState).toHaveBeenCalledWith(data, 'completed');
    });

    it('does not complete when no button is found', async () => {
      resolveWithRetry.mockResolvedValue(null);

      await buttonHandler.execute(mockData, true);

      expect(mockStateManager.setState).not.toHaveBeenCalledWith(mockData, 'completed');
    });

    it('should handle errors gracefully', async () => {
      const testError = new Error('Button not found');
      resolveWithRetry.mockRejectedValue(testError);

      await buttonHandler.execute(mockData, true);

      expect(mockStateManager.handleError).toHaveBeenCalledWith(testError, 'ButtonHandler', mockData, false);
    });

    it('should warn when button is not visible but continue execution', async () => {
      mockIsElementVisible.mockReturnValue(false);

      await buttonHandler.execute(mockData, false);

      expect(mockConsoleWarn).toHaveBeenCalledWith('Target button is not visible', { button: 'button' });
      expect(mockNavigationManager.ensureNavigationOpen).toHaveBeenCalled();
      expect(mockNavigationManager.highlightWithComment).toHaveBeenCalled();
    });

    it('should warn when button is not visible in do mode but continue execution', async () => {
      mockIsElementVisible.mockReturnValue(false);

      await buttonHandler.execute(mockData, true);

      expect(mockConsoleWarn).toHaveBeenCalledWith('Target button is not visible', { button: 'button' });
      expect(mockButtons[0]!.click).toHaveBeenCalled();
      expect(mockStateManager.setState).toHaveBeenCalledWith(mockData, 'completed');
    });
  });

  afterAll(() => {
    mockConsoleWarn.mockRestore();
  });
});
