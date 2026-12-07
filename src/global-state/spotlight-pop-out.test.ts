import { consumeSpotlightHubFocus, requestSpotlightHubFocus } from './spotlight-pop-out';

describe('spotlight hub focus', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('is consumed once', () => {
    expect(consumeSpotlightHubFocus()).toBe(false);
    requestSpotlightHubFocus();
    expect(consumeSpotlightHubFocus()).toBe(true);
    expect(consumeSpotlightHubFocus()).toBe(false);
  });

  it('expires when the sidebar never mounts', () => {
    jest.useFakeTimers();
    requestSpotlightHubFocus();
    jest.advanceTimersByTime(10_001);
    expect(consumeSpotlightHubFocus()).toBe(false);
  });
});
