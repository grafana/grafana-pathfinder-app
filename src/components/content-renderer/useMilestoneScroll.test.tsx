import React, { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useMilestoneScroll } from './useMilestoneScroll';

interface ReaderProps {
  reader?: string;
  milestone?: string;
  contentReady?: boolean;
  scrollLimit?: number;
  fragment?: string;
  scrollToFragment?: (fragment: string, content: HTMLElement) => void;
}

function Reader({ reader, milestone, fragment, scrollToFragment, contentReady }: ReaderProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  useMilestoneScroll(contentRef, reader, milestone, fragment, scrollToFragment, contentReady);
  return <div ref={contentRef} />;
}

function Scroller(props: ReaderProps) {
  return (
    <div data-testid="scroller" data-milestone-scroll-container data-scroll-limit={props.scrollLimit}>
      <Reader {...props} />
    </div>
  );
}

function scrollTo(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
}

it('starts a different milestone at the top, including when returning to a previously read milestone', () => {
  const { rerender } = render(<Scroller reader="navigation" milestone="one" />);
  const scroller = screen.getByTestId('scroller');
  scrollTo(scroller, 300);

  rerender(<Scroller reader="navigation" milestone="two" />);
  expect(scroller.scrollTop).toBe(0);
  scrollTo(scroller, 500);

  rerender(<Scroller reader="navigation" milestone="one" />);
  expect(scroller.scrollTop).toBe(0);
});

it('carries the same milestone position between scroll containers', () => {
  const first = render(<Scroller reader="handoff" milestone="one" />);
  scrollTo(screen.getByTestId('scroller'), 300);
  first.unmount();

  render(<Scroller reader="handoff" milestone="one" />);
  expect(screen.getByTestId('scroller').scrollTop).toBe(300);
});

it('keeps the previous position while there is no newly rendered milestone', () => {
  const { rerender } = render(<Scroller reader="loading" milestone="one" />);
  const scroller = screen.getByTestId('scroller');
  scrollTo(scroller, 300);

  rerender(<Scroller reader="loading" />);
  expect(scroller.scrollTop).toBe(300);
  scroller.scrollTop = 0;

  rerender(<Scroller reader="loading" milestone="one" />);
  expect(scroller.scrollTop).toBe(300);
});

it('starts a new milestone at the top while its snippets are still loading', () => {
  const { rerender } = render(<Scroller reader="pending-snippets" milestone="one" />);
  const scroller = screen.getByTestId('scroller');
  scrollTo(scroller, 300);

  rerender(<Scroller reader="pending-snippets" milestone="two" contentReady={false} />);
  expect(scroller.scrollTop).toBe(0);
  scrollTo(scroller, 100);

  rerender(<Scroller reader="pending-snippets" milestone="two" contentReady />);
  expect(scroller.scrollTop).toBe(100);
});

it.each([
  { case: 'grows after load', readyLimit: 700, readyTop: 450, scrollToTop: undefined, savedTop: 450 },
  { case: 'grows after reporting ready', readyLimit: 80, readyTop: 80, lateLimit: 700, savedTop: 450 },
  { case: 'stays too short', readyLimit: 80, readyTop: 80, scrollToTop: undefined, savedTop: 450 },
  { case: 'changes height while still too short', readyLimit: 80, readyTop: 80, reflowTop: 120, savedTop: 450 },
  {
    case: 'moves automatically without changing height',
    readyLimit: 80,
    readyTop: 80,
    automaticTop: 50,
    savedTop: 450,
  },
  { case: 'stays short and the learner scrolls', readyLimit: 80, readyTop: 80, scrollToTop: 30, savedTop: 30 },
])(
  'keeps the reading position when a handoff destination $case',
  ({ readyLimit, readyTop, lateLimit, reflowTop, automaticTop, scrollToTop, savedTop }) => {
    const positions = new WeakMap<Element, number>();
    const getTop = jest.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (this: Element) {
      return positions.get(this) ?? 0;
    });
    const setTop = jest.spyOn(Element.prototype, 'scrollTop', 'set').mockImplementation(function (this: Element, top) {
      positions.set(this, Math.min(top, Number(this.getAttribute('data-scroll-limit') ?? Infinity)));
    });

    const getHeight = jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return Number(this.getAttribute('data-scroll-limit') ?? 1000);
    });
    const previousObserver = global.ResizeObserver;
    let reportResize: (() => void) | undefined;
    global.ResizeObserver = class implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        reportResize = () => callback([], this);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    try {
      const source = render(<Scroller reader="short-handoff" milestone="one" />);
      scrollTo(screen.getByTestId('scroller'), 450);
      source.unmount();

      const reader = { reader: 'short-handoff', milestone: 'one' };
      const destination = render(<Scroller {...reader} contentReady={false} scrollLimit={80} />);
      const scroller = screen.getByTestId('scroller');
      expect(scroller.scrollTop).toBe(80);
      fireEvent.scroll(scroller);

      destination.rerender(<Scroller {...reader} contentReady scrollLimit={readyLimit} />);
      expect(scroller.scrollTop).toBe(readyTop);
      fireEvent.scroll(scroller);

      if (lateLimit !== undefined) {
        destination.rerender(<Scroller {...reader} contentReady scrollLimit={lateLimit} />);
        act(() => reportResize?.());
        expect(scroller.scrollTop).toBe(450);
      }

      if (reflowTop !== undefined) {
        destination.rerender(<Scroller {...reader} contentReady scrollLimit={reflowTop} />);
        scroller.scrollTop = reflowTop;
        fireEvent.scroll(scroller);
      }

      if (automaticTop !== undefined) {
        scroller.scrollTop = automaticTop;
        fireEvent.scroll(scroller);
      }

      if (scrollToTop !== undefined) {
        fireEvent.wheel(scroller);
        scrollTo(scroller, scrollToTop);
      }

      destination.unmount();
      render(<Scroller {...reader} scrollLimit={700} />);
      expect(screen.getByTestId('scroller').scrollTop).toBe(savedTop);
    } finally {
      global.ResizeObserver = previousObserver;
      getHeight.mockRestore();
      setTop.mockRestore();
      getTop.mockRestore();
    }
  }
);

describe('heading links', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function finishHeadingJump() {
    act(() => jest.advanceTimersByTime(100));
  }

  it('starts a new lesson at the top before attempting a heading jump', () => {
    const jump = jest.fn();
    const { rerender } = render(<Scroller reader="heading-navigation" milestone="one" />);
    const scroller = screen.getByTestId('scroller');
    scrollTo(scroller, 300);

    rerender(<Scroller reader="heading-navigation" milestone="two" fragment="heading" scrollToFragment={jump} />);

    expect(scroller.scrollTop).toBe(0);
    finishHeadingJump();
    expect(jump).toHaveBeenCalledWith('heading', scroller.firstChild);
    expect(scroller.scrollTop).toBe(0);
  });

  it('preserves the reading position across a handoff after following a heading link', () => {
    const jump = jest.fn();
    const props = { reader: 'heading-handoff', milestone: 'one', fragment: 'first-heading', scrollToFragment: jump };
    const source = render(<Scroller {...props} />);
    finishHeadingJump();
    expect(jump).toHaveBeenCalledTimes(1);
    scrollTo(screen.getByTestId('scroller'), 420);
    source.unmount();

    const destination = render(<Scroller {...props} />);
    expect(screen.getByTestId('scroller').scrollTop).toBe(420);
    finishHeadingJump();
    expect(jump).toHaveBeenCalledTimes(1);

    destination.rerender(<Scroller {...props} fragment="another-heading" />);
    finishHeadingJump();
    expect(jump).toHaveBeenLastCalledWith('another-heading', screen.getByTestId('scroller').firstChild);
  });

  it('follows a pending heading jump after a remount with no earlier jump', () => {
    const jump = jest.fn();
    const props = { reader: 'pending-heading', milestone: 'one', fragment: 'heading', scrollToFragment: jump };
    render(<Scroller {...props} />).unmount();
    render(<Scroller {...props} />);
    finishHeadingJump();
    expect(jump).toHaveBeenCalledTimes(1);
  });

  it('follows a heading link in standalone content', () => {
    const jump = jest.fn();
    render(<Scroller fragment="heading" scrollToFragment={jump} />);
    finishHeadingJump();
    expect(jump).toHaveBeenCalledTimes(1);
  });
});
