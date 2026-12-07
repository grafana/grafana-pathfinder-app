import { locationService } from '@grafana/runtime';
import { installFakePictureInPicture } from '../../../test-utils/fake-picture-in-picture';
import { canPopOutPathfinder, closePopOut, getPopOutWindow, onPopOutChange, popOutPathfinder } from './popOutStore';

jest.mock('@grafana/runtime', () => ({
  locationService: { push: jest.fn() },
}));

describe('popOutStore', () => {
  let pip: ReturnType<typeof installFakePictureInPicture>;

  beforeEach(() => {
    pip = installFakePictureInPicture();
  });

  afterEach(() => {
    closePopOut();
    pip.uninstall();
    jest.mocked(locationService.push).mockClear();
  });

  it('is unavailable without Document Picture-in-Picture', () => {
    pip.uninstall();
    expect(canPopOutPathfinder()).toBe(false);
  });

  it('opens one window, titled and styled like the tab', async () => {
    const style = document.createElement('style');
    style.textContent = '.guide { color: red; }';
    document.head.append(style);
    document.body.setAttribute('data-theme', 'dark');

    expect(canPopOutPathfinder()).toBe(true);
    await popOutPathfinder();
    const popOutWindow = getPopOutWindow();

    expect(popOutWindow?.document.title).toBe('Interactive learning');
    expect(popOutWindow?.document.head.textContent).toContain('.guide');
    expect(popOutWindow?.document.body.getAttribute('data-theme')).toBe('dark');
    // A second request while one is open opens nothing.
    await popOutPathfinder();
    expect(pip.requestWindow).toHaveBeenCalledTimes(1);

    style.remove();
    document.body.removeAttribute('data-theme');
  });

  it('reports opening and closing, whoever closes the window', async () => {
    const changed = jest.fn();
    const stop = onPopOutChange(changed);

    await popOutPathfinder();
    expect(changed).toHaveBeenCalledTimes(1);
    getPopOutWindow()?.close();
    expect(getPopOutWindow()).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
  });

  it('closes a window still being requested as soon as it opens', async () => {
    const opening = popOutPathfinder();
    closePopOut();
    await opening;
    expect(getPopOutWindow()).toBeNull();
  });

  it('routes a click on a Grafana link to the tab instead of navigating the window', async () => {
    await popOutPathfinder();
    const popOutWindow = getPopOutWindow()!;
    const link = popOutWindow.document.createElement('a');
    link.href = `${window.location.origin}/explore?left=1`;
    popOutWindow.document.body.append(link);

    const click = new popOutWindow.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(locationService.push).toHaveBeenCalledWith('/explore?left=1');
  });
});
