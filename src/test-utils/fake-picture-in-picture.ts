/**
 * Test double for Document Picture-in-Picture. Each window is an iframe's window, so, as in a browser, its elements
 * belong to another realm than the test's. Closing it fires `pagehide`, as a browser does.
 */
export function installFakePictureInPicture() {
  const windows: Window[] = [];
  const requestWindow = jest.fn(async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const popOutWindow = frame.contentWindow;
    if (!popOutWindow) {
      throw new Error('jsdom gave the iframe no window');
    }
    Reflect.set(popOutWindow, 'close', () => {
      popOutWindow.dispatchEvent(new popOutWindow.Event('pagehide'));
      frame.remove();
    });
    windows.push(popOutWindow);
    return popOutWindow;
  });
  Reflect.set(window, 'documentPictureInPicture', { requestWindow });
  // jsdom has neither; browsers always define them.
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });

  return {
    requestWindow,
    windows,
    uninstall() {
      for (const popOutWindow of windows) {
        popOutWindow.close();
      }
      Reflect.deleteProperty(window, 'documentPictureInPicture');
      Reflect.deleteProperty(window, 'isSecureContext');
    },
  };
}
