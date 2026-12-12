import { subscribeExternalDomChanges } from './external-dom-changes';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('subscribeExternalDomChanges', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('notifies on a change outside the ignored subtree and not on one inside it', async () => {
    document.body.innerHTML = '<div class="ignored"></div><div id="page"></div>';
    const listener = jest.fn();
    const unsubscribe = subscribeExternalDomChanges('.ignored', listener);

    document.querySelector('.ignored')!.appendChild(document.createElement('span'));
    await flush();
    expect(listener).not.toHaveBeenCalled();

    document.querySelector('#page')!.setAttribute('data-ready', 'true');
    await flush();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it('shares one observer between subscribers and stops it with the last one', async () => {
    const observe = jest.spyOn(MutationObserver.prototype, 'observe');
    const disconnect = jest.spyOn(MutationObserver.prototype, 'disconnect');
    const first = jest.fn();
    const second = jest.fn();

    const stopFirst = subscribeExternalDomChanges('.ignored', first);
    const stopSecond = subscribeExternalDomChanges('.ignored', second);
    expect(observe).toHaveBeenCalledTimes(1);

    document.body.appendChild(document.createElement('div'));
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stopFirst();
    expect(disconnect).not.toHaveBeenCalled();
    document.body.appendChild(document.createElement('div'));
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);

    stopSecond();
    expect(disconnect).toHaveBeenCalledTimes(1);
    observe.mockRestore();
    disconnect.mockRestore();
  });
});
