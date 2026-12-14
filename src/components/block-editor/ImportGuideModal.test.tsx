import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { testIds } from '../../constants/testIds';
import { ImportGuideModal } from './ImportGuideModal';

describe('ImportGuideModal drop zone', () => {
  let openFilePicker: jest.SpyInstance;

  beforeEach(() => {
    openFilePicker = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    render(<ImportGuideModal isOpen onImport={jest.fn()} onClose={jest.fn()} />);
  });

  afterEach(() => {
    openFilePicker.mockRestore();
  });

  it.each([
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])('opens the file picker on %s', (_name, key) => {
    const dropZone = screen.getByTestId(testIds.blockEditor.importDropZone);

    const notCancelled = fireEvent.keyDown(dropZone, { key });

    expect(openFilePicker).toHaveBeenCalledTimes(1);
    expect(notCancelled).toBe(false);
  });

  it('leaves other keys alone', () => {
    const dropZone = screen.getByTestId(testIds.blockEditor.importDropZone);

    const notCancelled = fireEvent.keyDown(dropZone, { key: 'Tab' });

    expect(openFilePicker).not.toHaveBeenCalled();
    expect(notCancelled).toBe(true);
  });

  it('still opens the file picker on click', () => {
    fireEvent.click(screen.getByTestId(testIds.blockEditor.importDropZone));

    expect(openFilePicker).toHaveBeenCalledTimes(1);
  });
});
