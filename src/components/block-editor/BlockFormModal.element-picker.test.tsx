import React from 'react';
import { flushSync } from 'react-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BlockFormModal } from './BlockFormModal';

const PICKER_BANNER = 'Click any element to capture its selector';

async function renderCodeBlockModal() {
  const onCancel = jest.fn();
  render(<BlockFormModal blockType="code-block" onSubmit={jest.fn()} onCancel={onCancel} />);
  await waitFor(() => expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement));
  const code = screen.getByPlaceholderText('// Paste your code here');
  fireEvent.change(code, { target: { value: 'console.log(1);' } });
  return { onCancel, code };
}

async function startPickerFromKeyboard() {
  const pickButton = screen.getByRole('button', { name: /Pick element/ });
  await act(async () => pickButton.focus());
  // jsdom does not synthesize the click browsers fire for Enter/Space on a native button.
  fireEvent.click(pickButton);
  expect(screen.getByText(PICKER_BANNER)).toBeInTheDocument();
  return pickButton;
}

// Browsers let React commit between listeners, so if Escape propagates, the modal sees the picker already cancelled.
function pressEscapeLikeABrowser(target: Element) {
  const commitPendingRender = () => flushSync(() => {});
  document.body.addEventListener('keydown', commitPendingRender, { capture: true });
  fireEvent.keyDown(target, { key: 'Escape' });
  document.body.removeEventListener('keydown', commitPendingRender, { capture: true });
}

function expectPickerClosedAndModalKept(onCancel: jest.Mock, code: HTMLElement) {
  expect(screen.queryByText(PICKER_BANNER)).not.toBeInTheDocument();
  expect(onCancel).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(code).toHaveValue('console.log(1);');
}

describe('BlockFormModal element picker Escape', () => {
  let canvasSpy: jest.SpyInstance;
  beforeAll(() => {
    canvasSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ measureText: () => ({ width: 100 }) } as unknown as CanvasRenderingContext2D);
  });
  afterAll(() => canvasSpy.mockRestore());

  it('cancels the picker when focus is still on the Pick element button', async () => {
    const { onCancel, code } = await renderCodeBlockModal();
    const pickButton = await startPickerFromKeyboard();
    expect(pickButton).toHaveFocus();

    pressEscapeLikeABrowser(pickButton);

    expectPickerClosedAndModalKept(onCancel, code);
  });

  it('cancels the picker when focus is on the page body', async () => {
    const { onCancel, code } = await renderCodeBlockModal();
    const pickButton = await startPickerFromKeyboard();
    act(() => pickButton.blur());
    expect(document.body).toHaveFocus();

    pressEscapeLikeABrowser(document.body);

    expectPickerClosedAndModalKept(onCancel, code);
  });
});
