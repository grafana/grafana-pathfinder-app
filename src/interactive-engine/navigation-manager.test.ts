import { NavigationManager } from './navigation-manager';
import { INTERACTIVE_CONFIG } from '../constants/interactive-config';
import * as elementValidator from '../lib/dom';
import { addGlobalInteractiveStyles } from '../styles/interactive.overlay.styles';

// Mock the element validator functions
jest.mock('../lib/dom');

// Mock ResizeObserver which is not available in jsdom
class MockResizeObserver {
  observe = jest.fn();
  unobserve = jest.fn();
  disconnect = jest.fn();
}
global.ResizeObserver = MockResizeObserver as any;

const mockIsElementVisible = elementValidator.isElementVisible as jest.MockedFunction<
  typeof elementValidator.isElementVisible
>;

const mockDescribeElement = elementValidator.describeElement as jest.MockedFunction<
  typeof elementValidator.describeElement
>;
const mockHasFixedPosition = elementValidator.hasFixedPosition as jest.MockedFunction<
  typeof elementValidator.hasFixedPosition
>;
const mockIsInViewport = elementValidator.isInViewport as jest.MockedFunction<typeof elementValidator.isInViewport>;
const mockGetScrollParent = elementValidator.getScrollParent as jest.MockedFunction<
  typeof elementValidator.getScrollParent
>;
const mockGetStickyHeaderOffset = elementValidator.getStickyHeaderOffset as jest.MockedFunction<
  typeof elementValidator.getStickyHeaderOffset
>;
const mockGetVisibleHighlightTarget = elementValidator.getVisibleHighlightTarget as jest.MockedFunction<
  typeof elementValidator.getVisibleHighlightTarget
>;

// Mock console.warn to avoid noise in tests
const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});

describe('NavigationManager', () => {
  let navigationManager: NavigationManager;
  let mockElement: HTMLElement;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDescribeElement.mockReturnValue('div');
    navigationManager = new NavigationManager();

    // Create mock element
    mockElement = document.createElement('div');
    mockElement.style.width = '100px';
    mockElement.style.height = '100px';
    document.body.appendChild(mockElement);

    // Default mock implementations
    mockIsElementVisible.mockReturnValue(true);
    mockHasFixedPosition.mockReturnValue(false);
    mockIsInViewport.mockReturnValue(false);
    mockGetScrollParent.mockReturnValue(document.documentElement);
    // Default: return the element itself (pass-through for non-input elements)
    mockGetVisibleHighlightTarget.mockImplementation((el) => el);

    // Mock scrollIntoView
    mockElement.scrollIntoView = jest.fn();

    // Mock window.innerHeight for viewport calculations
    Object.defineProperty(window, 'innerHeight', {
      writable: true,
      configurable: true,
      value: 768,
    });

    // Mock getBoundingClientRect
    mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
      top: 100,
      left: 100,
      bottom: 200,
      right: 200,
      width: 100,
      height: 100,
    });
  });

  afterEach(() => {
    // Remove mockElement from its parent (could be document.body or a custom container)
    if (mockElement.parentElement) {
      mockElement.parentElement.removeChild(mockElement);
    }
  });

  afterAll(() => {
    mockConsoleWarn.mockRestore();
  });

  describe('ensureElementVisible', () => {
    it('should warn when element is not visible', async () => {
      mockIsElementVisible.mockReturnValue(false);
      mockIsInViewport.mockReturnValue(false);

      await navigationManager.ensureElementVisible(mockElement);

      expect(mockConsoleWarn).toHaveBeenCalledWith('Element is hidden or not visible', { element: 'div' });
    });

    it('should scroll element into view when not in viewport', async () => {
      mockIsElementVisible.mockReturnValue(true);
      mockHasFixedPosition.mockReturnValue(false);
      mockIsInViewport.mockReturnValue(false);
      mockGetScrollParent.mockReturnValue(document.documentElement);

      // Element is outside viewport (below the fold)
      mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
        top: 2000, // Way below viewport
        left: 100,
        bottom: 2100,
        right: 200,
        width: 100,
        height: 100,
      });

      await navigationManager.ensureElementVisible(mockElement);

      expect(mockElement.scrollIntoView).toHaveBeenCalledWith({
        behavior: 'smooth',
        block: 'start',
        inline: 'nearest',
      });
    });

    it('should handle custom scroll containers', async () => {
      const customContainer = document.createElement('div');
      customContainer.style.overflow = 'auto';
      customContainer.style.height = '200px';
      customContainer.scrollBy = jest.fn();
      customContainer.getBoundingClientRect = jest.fn().mockReturnValue({
        top: 0,
        left: 0,
        bottom: 200,
        right: 300,
        width: 300,
        height: 200,
      });

      document.body.appendChild(customContainer);
      customContainer.appendChild(mockElement);

      mockIsElementVisible.mockReturnValue(true);
      mockHasFixedPosition.mockReturnValue(false);
      mockIsInViewport.mockReturnValue(false);
      mockGetScrollParent.mockReturnValue(customContainer);

      // Element is outside container viewport
      mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
        top: 300, // Outside container (container bottom is 200)
        left: 100,
        bottom: 400,
        right: 200,
        width: 100,
        height: 100,
      });

      await navigationManager.ensureElementVisible(mockElement);

      // Should scroll with smooth behavior
      expect(mockElement.scrollIntoView).toHaveBeenCalledWith({
        behavior: 'smooth',
        block: 'start',
        inline: 'nearest',
      });

      document.body.removeChild(customContainer);
    });

    it('should not scroll custom container when element is already visible within it', async () => {
      const customContainer = document.createElement('div');
      customContainer.style.overflow = 'auto';
      customContainer.style.height = '200px';
      customContainer.scrollBy = jest.fn();
      customContainer.getBoundingClientRect = jest.fn().mockReturnValue({
        top: 0,
        left: 0,
        bottom: 200,
        right: 300,
        width: 300,
        height: 200,
      });

      document.body.appendChild(customContainer);
      customContainer.appendChild(mockElement);

      mockIsElementVisible.mockReturnValue(true);
      mockHasFixedPosition.mockReturnValue(false);
      mockIsInViewport.mockReturnValue(false);
      mockGetScrollParent.mockReturnValue(customContainer);
      mockGetStickyHeaderOffset.mockReturnValue(0);

      // Element is inside container viewport
      mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
        top: 50,
        left: 100,
        bottom: 150,
        right: 200,
        width: 100,
        height: 100,
      });

      await navigationManager.ensureElementVisible(mockElement);

      expect(customContainer.scrollBy).not.toHaveBeenCalled();
      expect(mockElement.scrollIntoView).not.toHaveBeenCalled();

      document.body.removeChild(customContainer);
    });

    describe('scroll parent that only scrolls horizontally, below the fold', () => {
      let tableWrapper: HTMLElement;

      beforeEach(() => {
        tableWrapper = document.createElement('div');
        tableWrapper.style.overflowX = 'auto';
        tableWrapper.getBoundingClientRect = jest.fn().mockReturnValue({
          top: window.innerHeight + 700,
          left: 0,
          bottom: window.innerHeight + 1000,
          right: 400,
          width: 400,
          height: 300,
        });
        document.body.appendChild(tableWrapper);
        tableWrapper.appendChild(mockElement);

        mockGetScrollParent.mockReturnValue(tableWrapper);
        mockGetStickyHeaderOffset.mockReturnValue(70);
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: window.innerHeight + 850,
          left: 100,
          bottom: window.innerHeight + 870,
          right: 200,
          width: 100,
          height: 20,
        });
      });

      afterEach(() => {
        document.body.removeChild(tableWrapper);
      });

      it('scrolls the page when the target is inside the wrapper but outside the viewport', async () => {
        await navigationManager.ensureElementVisible(mockElement);

        expect(mockElement.scrollIntoView).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'start',
          inline: 'nearest',
        });
      });

      it('pads the page scroll below the sticky header while scrolling, then restores it', async () => {
        let pagePaddingDuringScroll = '';
        (mockElement.scrollIntoView as jest.Mock).mockImplementation(() => {
          pagePaddingDuringScroll = document.documentElement.style.scrollPaddingTop;
        });

        await navigationManager.ensureElementVisible(mockElement);

        expect(pagePaddingDuringScroll).toBe('80px');
        expect(document.documentElement.style.scrollPaddingTop).toBe('');
      });

      describe('while the page scrolls', () => {
        let settled: boolean;
        let visible: Promise<void>;

        beforeEach(() => {
          jest.useFakeTimers();
          (mockElement.scrollIntoView as jest.Mock).mockImplementation(() => {
            setTimeout(() => document.dispatchEvent(new Event('scroll')), 16);
          });
          settled = false;
          visible = navigationManager.ensureElementVisible(mockElement).then(() => {
            settled = true;
          });
        });

        afterEach(() => {
          jest.useRealTimers();
        });

        it('resolves only after the page scroll ends', async () => {
          await jest.advanceTimersByTimeAsync(300);
          expect(settled).toBe(false);

          document.dispatchEvent(new Event('scrollend'));
          await visible;
          expect(settled).toBe(true);
        });

        it('keeps waiting for the page when the wrapper scroll ends first', async () => {
          tableWrapper.dispatchEvent(new Event('scroll'));
          await jest.advanceTimersByTimeAsync(16);

          tableWrapper.dispatchEvent(new Event('scrollend'));
          await jest.advanceTimersByTimeAsync(0);
          expect(settled).toBe(false);

          document.dispatchEvent(new Event('scrollend'));
          await visible;
          expect(settled).toBe(true);
        });

        it('ignores scrolling elsewhere on the page', async () => {
          const sidePanel = document.createElement('div');
          document.body.appendChild(sidePanel);

          sidePanel.dispatchEvent(new Event('scroll'));
          sidePanel.dispatchEvent(new Event('scrollend'));
          await jest.advanceTimersByTimeAsync(300);
          expect(settled).toBe(false);

          document.dispatchEvent(new Event('scrollend'));
          await visible;
          expect(settled).toBe(true);
          document.body.removeChild(sidePanel);
        });

        it('stops waiting when scrollend never fires', async () => {
          await jest.advanceTimersByTimeAsync(1500);
          expect(settled).toBe(true);
        });
      });
    });
  });

  describe('clearAllHighlights', () => {
    it('should remove all highlight outlines', () => {
      const outline1 = document.createElement('div');
      outline1.className = 'interactive-highlight-outline';
      const outline2 = document.createElement('div');
      outline2.className = 'interactive-highlight-outline';

      document.body.appendChild(outline1);
      document.body.appendChild(outline2);

      navigationManager.clearAllHighlights();

      expect(document.querySelectorAll('.interactive-highlight-outline').length).toBe(0);
    });

    it('should remove all comment boxes', () => {
      const comment1 = document.createElement('div');
      comment1.className = 'interactive-comment-box';
      const comment2 = document.createElement('div');
      comment2.className = 'interactive-comment-box';

      document.body.appendChild(comment1);
      document.body.appendChild(comment2);

      navigationManager.clearAllHighlights();

      expect(document.querySelectorAll('.interactive-comment-box').length).toBe(0);
    });

    it('should remove highlighted classes from elements', () => {
      const element = document.createElement('div');
      element.className = 'interactive-guided-active';

      document.body.appendChild(element);

      navigationManager.clearAllHighlights();

      expect(element.classList.contains('interactive-guided-active')).toBe(false);

      document.body.removeChild(element);
    });

    it('should remove dot indicators in addition to outlines', () => {
      const outline = document.createElement('div');
      outline.className = 'interactive-highlight-outline';
      const dot = document.createElement('div');
      dot.className = 'interactive-highlight-dot';

      document.body.appendChild(outline);
      document.body.appendChild(dot);

      navigationManager.clearAllHighlights();

      expect(document.querySelectorAll('.interactive-highlight-outline').length).toBe(0);
      expect(document.querySelectorAll('.interactive-highlight-dot').length).toBe(0);
    });
  });

  describe('highlightWithComment', () => {
    beforeEach(() => {
      // Reset mocks for highlight tests
      mockIsElementVisible.mockReturnValue(true);
      mockGetScrollParent.mockReturnValue(document.documentElement);
      mockGetStickyHeaderOffset.mockReturnValue(0);
    });

    afterEach(() => {
      // Clean up any highlights after each test
      navigationManager.clearAllHighlights();
    });

    describe('normal elements (>= minDimensionForBox, 10px)', () => {
      it('should create bounding box highlight for visible element', async () => {
        // Element with normal dimensions
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        const highlight = document.querySelector('.interactive-highlight-outline');
        expect(highlight).not.toBeNull();
        expect(highlight?.className).toBe('interactive-highlight-outline');
      });

      it('should position box with 4px padding around element', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 150,
          right: 150,
          width: 50,
          height: 50,
        });

        await navigationManager.highlightWithComment(mockElement);

        const highlight = document.querySelector('.interactive-highlight-outline') as HTMLElement;
        expect(highlight).not.toBeNull();

        // Should have padding of 4px on each side, total 8px added to dimensions
        const width = highlight?.style.getPropertyValue('--highlight-width');
        const height = highlight?.style.getPropertyValue('--highlight-height');
        expect(width).toBe('58px'); // 50 + 8
        expect(height).toBe('58px'); // 50 + 8
      });

      it('should create comment box when comment provided', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        const commentBox = document.querySelector('.interactive-comment-box');
        expect(commentBox).not.toBeNull();
      });

      it('should reject elements with no valid position (0,0,0,0)', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 0,
          left: 0,
          bottom: 0,
          right: 0,
          width: 0,
          height: 0,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        // Should NOT create highlight for invalid element
        const highlight = document.querySelector('.interactive-highlight-outline');
        expect(highlight).toBeNull();
        expect(mockConsoleWarn).toHaveBeenCalledWith(
          'Cannot highlight element: invalid position or dimensions',
          expect.any(Object)
        );
      });
    });

    describe('small elements (< minDimensionForBox, 10px)', () => {
      it('should use dot indicator for elements with width < 10px', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 110,
          right: 101, // 1px wide (like Monaco textarea)
          width: 1,
          height: 10,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        // Should create dot indicator instead of bounding box
        const dot = document.querySelector('.interactive-highlight-dot');
        expect(dot).not.toBeNull();
      });

      it('should use dot indicator for elements with height < 10px', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 105,
          right: 200,
          width: 100,
          height: 5, // Very short element
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        const dot = document.querySelector('.interactive-highlight-dot');
        expect(dot).not.toBeNull();
      });

      it('should position dot at element center', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 200,
          bottom: 110,
          right: 201,
          width: 1,
          height: 10,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        const dot = document.querySelector('.interactive-highlight-dot') as HTMLElement;
        expect(dot).not.toBeNull();

        // Dot should be positioned at center of element
        const dotTop = dot?.style.getPropertyValue('--highlight-top');
        const dotLeft = dot?.style.getPropertyValue('--highlight-left');
        // Center: top + height/2 = 100 + 5 = 105, left + width/2 = 200 + 0.5 = 200.5
        expect(dotTop).toBe('105px');
        expect(dotLeft).toBe('200.5px');
      });
    });

    describe('hidden elements', () => {
      it.each([undefined, '', '   '])('shows the visibility note without a tooltip (%p)', async (comment) => {
        mockIsElementVisible.mockReturnValue(false);
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement, comment);

        const commentBox = document.querySelector('.interactive-comment-box');
        expect(commentBox).not.toBeNull();
        expect(commentBox?.querySelector('.interactive-comment-description')).toBeNull();
        expect(commentBox?.querySelector('.interactive-comment-visibility-note')?.textContent).toBe(
          'This item may be hidden until you open its menu or panel.'
        );
      });

      it('keeps a wide hidden target comment inside the viewport initially and after movement', async () => {
        mockIsElementVisible.mockReturnValue(false);
        const rect = { top: 100, left: 20, bottom: 200, right: 920, width: 900, height: 100 };
        mockElement.getBoundingClientRect = jest.fn().mockImplementation(() => rect);

        await navigationManager.highlightWithComment(mockElement, 'Open the default route');

        const comment = document.querySelector<HTMLElement>('.interactive-comment-box')!;
        const assertPosition = () => {
          expect(parseFloat(comment.style.left)).toBeGreaterThanOrEqual(8);
          expect(parseFloat(comment.style.left) + 420).toBeLessThanOrEqual(window.innerWidth - 8);
          expect(parseFloat(comment.style.top)).toBe(rect.bottom + 20);
        };
        try {
          assertPosition();
          rect.top += 40;
          rect.bottom += 40;
          window.dispatchEvent(new Event('resize'));
          await new Promise((resolve) => setTimeout(resolve, 200));
          assertPosition();
        } finally {
          navigationManager.clearAllHighlights();
        }
      });

      it('should use dot indicator and show warning for hidden elements', async () => {
        mockIsElementVisible.mockReturnValue(false);
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        // Should use dot indicator for hidden elements
        const dot = document.querySelector('.interactive-highlight-dot');
        expect(dot).not.toBeNull();

        // Comment should include hidden warning
        const commentBox = document.querySelector('.interactive-comment-box');
        expect(commentBox?.textContent).toContain('hidden');
      });

      it('should keep the original tooltip separate from the hidden item note', async () => {
        mockIsElementVisible.mockReturnValue(false);
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement, 'Original comment');

        const commentBox = document.querySelector('.interactive-comment-box');
        const description = commentBox?.querySelector('.interactive-comment-description');
        const note = commentBox?.querySelector('.interactive-comment-visibility-note');
        expect(description?.textContent).toBe('Original comment');
        expect(note?.textContent).toBe('This item may be hidden until you open its menu or panel.');
        expect(description?.nextElementSibling).toBe(note);
      });

      it('should check visibility on highlightTarget, not original element (dropdown input fix)', async () => {
        // Simulate a hidden input inside a dropdown - getVisibleHighlightTarget returns visible parent
        const visibleParent = document.createElement('div');
        visibleParent.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });
        visibleParent.scrollIntoView = jest.fn();
        document.body.appendChild(visibleParent);

        // Original element is "hidden" (would fail isElementVisible)
        // but getVisibleHighlightTarget returns the visible parent
        mockGetVisibleHighlightTarget.mockReturnValue(visibleParent);

        // isElementVisible will be called with highlightTarget (visibleParent), not element
        // So we need to make it return true for visibleParent
        mockIsElementVisible.mockImplementation((el) => el === visibleParent);

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        // Should use bounding box (not dot) since visibleParent is visible and large enough
        const outline = document.querySelector('.interactive-highlight-outline');
        const dot = document.querySelector('.interactive-highlight-dot');
        expect(outline).not.toBeNull();
        expect(dot).toBeNull();

        // Should NOT show hidden warning since highlightTarget is visible
        const commentBox = document.querySelector('.interactive-comment-box');
        expect(commentBox?.querySelector('.interactive-comment-visibility-note')).toBeNull();
        expect(commentBox?.textContent).toContain('Test comment');

        // Clean up
        document.body.removeChild(visibleParent);
      });
    });

    describe('highlight cleanup', () => {
      const rectOf = (size: number) => ({
        top: 100,
        left: 100,
        bottom: 100 + size,
        right: 100 + size,
        width: size,
        height: size,
      });
      const countHighlights = () =>
        document.querySelectorAll('.interactive-highlight-outline, .interactive-highlight-dot').length;
      const countTooltips = () => document.querySelectorAll('.interactive-comment-box').length;

      describe.each([
        ['outline', 50],
        ['dot', 5],
      ])('of a "Show me" %s', (_kind, size) => {
        beforeEach(async () => {
          jest.useFakeTimers();
          mockElement.getBoundingClientRect = jest.fn().mockReturnValue(rectOf(size));
          await navigationManager.highlightWithComment(mockElement, 'Read me');
          jest.advanceTimersByTime(INTERACTIVE_CONFIG.cleanup.clickOutsideDelay);
        });

        afterEach(() => {
          navigationManager.clearAllHighlights();
          jest.useRealTimers();
        });

        it('keeps the highlight and the tooltip over time and while the page scrolls', () => {
          jest.advanceTimersByTime(60_000);
          document.dispatchEvent(new Event('scroll'));
          window.dispatchEvent(new Event('scroll'));
          jest.advanceTimersByTime(1000);

          expect([countHighlights(), countTooltips()]).toEqual([1, 1]);
        });

        it('removes only the tooltip with its close button', () => {
          document.querySelector<HTMLElement>('.interactive-comment-close')!.click();

          expect([countHighlights(), countTooltips()]).toEqual([1, 0]);
        });

        it('removes both when the reader clicks somewhere else', () => {
          mockElement.click();
          expect([countHighlights(), countTooltips()]).toEqual([1, 1]);

          document.body.click();
          expect([countHighlights(), countTooltips()]).toEqual([0, 0]);
        });

        it('still removes the highlight by a click after the tooltip was closed', () => {
          document.querySelector<HTMLElement>('.interactive-comment-close')!.click();
          document.body.click();

          expect(countHighlights()).toBe(0);
        });
      });

      it('leaves closing a guided step to its cancel callback', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue(rectOf(50));
        const onCancel = jest.fn();
        await navigationManager.highlightWithComment(mockElement, 'Guided', false, undefined, undefined, onCancel);

        document.querySelector<HTMLElement>('.interactive-comment-close')!.click();

        expect(onCancel).toHaveBeenCalledTimes(1);
        expect([countHighlights(), countTooltips()]).toEqual([1, 1]);
      });

      it('replaces the previous highlight', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue(rectOf(5));
        await navigationManager.highlightWithComment(mockElement, 'First');
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue(rectOf(50));
        await navigationManager.highlightWithComment(mockElement, 'Second');

        expect([countHighlights(), countTooltips()]).toEqual([1, 1]);
        expect(document.querySelector('.interactive-comment-box')?.textContent).toContain('Second');
      });

      it('should remove comment box when highlight is cleared', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        // Verify both highlight and comment box exist
        expect(document.querySelectorAll('.interactive-highlight-outline')).toHaveLength(1);
        expect(document.querySelectorAll('.interactive-comment-box')).toHaveLength(1);

        // Clear all highlights
        navigationManager.clearAllHighlights();

        // Both should be removed
        expect(document.querySelectorAll('.interactive-highlight-outline')).toHaveLength(0);
        expect(document.querySelectorAll('.interactive-comment-box')).toHaveLength(0);
      });

      it('should remove dot indicator and comment box when cleared', async () => {
        // Small element triggers dot mode
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 105,
          right: 105,
          width: 5,
          height: 5,
        });

        await navigationManager.highlightWithComment(mockElement, 'Test comment');

        // Verify both dot and comment box exist
        expect(document.querySelectorAll('.interactive-highlight-dot')).toHaveLength(1);
        expect(document.querySelectorAll('.interactive-comment-box')).toHaveLength(1);

        // Clear all highlights
        navigationManager.clearAllHighlights();

        // Both should be removed
        expect(document.querySelectorAll('.interactive-highlight-dot')).toHaveLength(0);
        expect(document.querySelectorAll('.interactive-comment-box')).toHaveLength(0);
      });
    });

    describe('highlight variants', () => {
      const reducedMotionAnimation = (element: Element) =>
        Array.from(document.styleSheets)
          .flatMap((sheet) => Array.from(sheet.cssRules))
          .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText.includes('reduce'))
          .flatMap((rule) => Array.from(rule.cssRules) as CSSStyleRule[])
          .filter((rule) => element.matches(rule.selectorText))
          .map((rule) => rule.style.getPropertyValue('animation'))
          .find(Boolean);

      beforeEach(() => {
        document.getElementById('interactive-global-styles')?.remove();
        addGlobalInteractiveStyles();
      });

      it.each([
        ['normal outline', 50, true, 'interactive-highlight-outline'],
        ['persistent outline', 50, false, 'interactive-highlight-outline interactive-highlight-persistent'],
        ['normal dot', 5, true, 'interactive-highlight-dot'],
        ['persistent dot', 5, false, 'interactive-highlight-dot interactive-highlight-persistent'],
      ])(
        'renders the %s without catching clicks or moving under reduced motion',
        async (_name, size, autoCleanup, className) => {
          mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
            top: 100,
            left: 100,
            bottom: 100 + size,
            right: 100 + size,
            width: size,
            height: size,
          });

          await navigationManager.highlightWithComment(mockElement, undefined, autoCleanup);

          const highlight = document.querySelector<HTMLElement>(
            '.interactive-highlight-outline, .interactive-highlight-dot'
          )!;
          expect(highlight.className).toBe(className);
          expect(getComputedStyle(highlight).pointerEvents).toBe('none');
          expect(reducedMotionAnimation(highlight)).toBe('none');
        }
      );
    });

    describe('position tracking', () => {
      it('keeps a sized target visible at the viewport origin', async () => {
        mockElement.getBoundingClientRect = jest
          .fn()
          .mockReturnValue({ top: 0, left: 0, bottom: 100, right: 100, width: 100, height: 100 });
        await navigationManager.highlightWithComment(mockElement, undefined, false);
        window.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => setTimeout(resolve, 200));
        const highlight = document.querySelector<HTMLElement>('.interactive-highlight-outline')!;
        expect(highlight.style.display).not.toBe('none');
      });

      it('should update highlight position when element moves', async () => {
        // Initial position
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement);

        const highlight = document.querySelector('.interactive-highlight-outline') as HTMLElement;
        expect(highlight).not.toBeNull();

        // Verify initial position
        expect(highlight.style.getPropertyValue('--highlight-top')).toBe('96px'); // 100 - 4

        // Simulate element moving (window resize)
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 200, // Moved down
          left: 100,
          bottom: 300,
          right: 200,
          width: 100,
          height: 100,
        });

        // Trigger resize event
        window.dispatchEvent(new Event('resize'));

        // Wait for debounced update
        await new Promise((resolve) => setTimeout(resolve, 200));

        // Position should be updated
        expect(highlight.style.getPropertyValue('--highlight-top')).toBe('196px'); // 200 - 4
      });

      it('should hide highlight when element is removed from DOM', async () => {
        mockElement.getBoundingClientRect = jest.fn().mockReturnValue({
          top: 100,
          left: 100,
          bottom: 200,
          right: 200,
          width: 100,
          height: 100,
        });

        await navigationManager.highlightWithComment(mockElement);

        const highlight = document.querySelector('.interactive-highlight-outline') as HTMLElement;
        expect(highlight).not.toBeNull();

        // Remove element from DOM
        mockElement.parentElement?.removeChild(mockElement);

        // Trigger resize to trigger position check
        window.dispatchEvent(new Event('resize'));

        // Wait for debounced update
        await new Promise((resolve) => setTimeout(resolve, 200));

        // Highlight should be hidden
        expect(highlight.style.display).toBe('none');
      });
    });
  });

  describe('openAndDockNavigation', () => {
    // Grafana's `#dock-menu-button` exists in both docked and overlay states with opposite
    // semantics — its `aria-label` flips between "Dock menu" (overlay → click to dock)
    // and "Undock menu" (docked → click would undock). These tests pin the discrimination.
    let megaMenuToggle: HTMLButtonElement;
    let dockMenuButton: HTMLButtonElement;
    let navItem: HTMLAnchorElement;
    let dockClickSpy: jest.Mock;

    beforeEach(() => {
      // openAndDockNavigation early-warns and returns if this toggle is missing.
      megaMenuToggle = document.createElement('button');
      megaMenuToggle.id = 'mega-menu-toggle';
      document.body.appendChild(megaMenuToggle);

      // Matches NAV_ITEM_SELECTOR so `navItemsVisible` is true and the
      // function takes the early-return code path (lines 1529 / 1539).
      navItem = document.createElement('a');
      navItem.setAttribute('data-testid', 'data-testid Nav menu item');
      document.body.appendChild(navItem);

      // Dock button present in both docked and overlay states; aria-label is what each test configures.
      dockMenuButton = document.createElement('button');
      dockMenuButton.id = 'dock-menu-button';
      document.body.appendChild(dockMenuButton);

      dockClickSpy = jest.fn();
      dockMenuButton.click = dockClickSpy;
    });

    afterEach(() => {
      megaMenuToggle.remove();
      navItem.remove();
      dockMenuButton.remove();
    });

    it('docks the nav when invoked with the nav in overlay mode', async () => {
      // Overlay state: clicking the dock button docks the nav (desired behavior).
      dockMenuButton.setAttribute('aria-label', 'Dock menu');

      await navigationManager.openAndDockNavigation();

      expect(dockClickSpy).toHaveBeenCalledTimes(1);
    });

    it('does not click the dock button when the nav is already docked', async () => {
      // Docked state: clicking the dock button would UNDOCK the nav — must be a no-op.
      // This locks in the intent of #709.
      dockMenuButton.setAttribute('aria-label', 'Undock menu');

      await navigationManager.openAndDockNavigation();

      expect(dockClickSpy).not.toHaveBeenCalled();
    });
  });

  describe('ensureNavigationOpen context check', () => {
    let megaMenuToggle: HTMLButtonElement;
    let toggleClickSpy: jest.Mock;

    beforeEach(() => {
      megaMenuToggle = document.createElement('button');
      megaMenuToggle.id = 'mega-menu-toggle';
      document.body.appendChild(megaMenuToggle);

      toggleClickSpy = jest.fn();
      megaMenuToggle.click = toggleClickSpy;
    });

    afterEach(() => {
      megaMenuToggle.remove();
    });

    it('leaves the sidebar closed for a target inside a page toolbar <nav>', async () => {
      // Grafana wraps page toolbars in <nav> (e.g. `nav.page-toolbar` in Explore), so
      // targets like the data source picker must not trigger an open-and-dock.
      const toolbar = document.createElement('nav');
      toolbar.className = 'page-toolbar';
      const target = document.createElement('div');
      toolbar.appendChild(target);
      document.body.appendChild(toolbar);

      await navigationManager.ensureNavigationOpen(target);

      expect(toggleClickSpy).not.toHaveBeenCalled();

      toolbar.remove();
    });

    it('opens the sidebar for a target inside the mega menu', async () => {
      const megaMenu = document.createElement('div');
      megaMenu.setAttribute('data-testid', 'data-testid navigation mega-menu');
      const target = document.createElement('a');
      megaMenu.appendChild(target);
      document.body.appendChild(megaMenu);

      await navigationManager.ensureNavigationOpen(target);

      expect(toggleClickSpy).toHaveBeenCalledTimes(1);

      megaMenu.remove();
    });
  });
});
