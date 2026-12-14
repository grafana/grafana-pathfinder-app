import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { testIds } from '../../constants/testIds';
import { ImportMarkdownModal } from './ImportMarkdownModal';

function renderModal() {
  const onImport = jest.fn();
  const onClose = jest.fn();
  render(<ImportMarkdownModal isOpen onImport={onImport} onClose={onClose} />);
  return { onImport, onClose };
}

const typeMarkdown = (value: string) =>
  fireEvent.change(screen.getByTestId(testIds.blockEditor.importMarkdownInput), { target: { value } });
const importButton = () => screen.getByTestId(testIds.blockEditor.importMarkdownButton);

describe('ImportMarkdownModal', () => {
  it('disables import until there is something to import', () => {
    renderModal();

    expect(importButton()).toBeDisabled();
    typeMarkdown('   ');
    expect(importButton()).toBeDisabled();
  });

  it('says why nothing imports when the text is only front matter', () => {
    renderModal();

    typeMarkdown('---\ntitle: x\n---\n');
    expect(importButton()).toBeDisabled();
    expect(screen.getByText('Only front matter was found, and front matter is not imported.')).toBeInTheDocument();
  });

  it('refuses pasted text longer than the file size limit without converting it', () => {
    renderModal();

    typeMarkdown(`# Big\n\n${'x'.repeat(1024 * 1024)}`);
    expect(importButton()).toBeDisabled();
    expect(screen.getByText('The text is longer than 1 MB. Import a smaller part at a time.')).toBeInTheDocument();
  });

  it('imports clean CommonMark straight away, one block per heading', () => {
    const { onImport, onClose } = renderModal();

    typeMarkdown('# One\n\nFirst.\n\n# Two\n\nSecond.');
    expect(screen.getByText('2 markdown blocks will be added after your existing content.')).toBeInTheDocument();
    fireEvent.click(importButton());

    expect(onImport).toHaveBeenCalledWith([
      { type: 'markdown', content: '# One\n\nFirst.' },
      { type: 'markdown', content: '# Two\n\nSecond.' },
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it('warns about lossy content before inserting, and imports on confirmation', () => {
    const { onImport } = renderModal();

    typeMarkdown('---\ntitle: x\n---\n<div>raw</div>');
    fireEvent.click(importButton());

    expect(onImport).not.toHaveBeenCalled();
    expect(screen.getByText('Some content will not import cleanly')).toBeInTheDocument();
    expect(screen.getByText(/Front matter at the top of the file is not imported/)).toBeInTheDocument();
    expect(screen.getByText(/Raw HTML is kept as written/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Import anyway' }));
    expect(onImport).toHaveBeenCalledWith([{ type: 'markdown', content: '<div>raw</div>' }]);
  });

  it('leaves the guide unchanged when the warning is cancelled', () => {
    const { onImport, onClose } = renderModal();

    typeMarkdown('| a |\n| - |\n| 1 |');
    fireEvent.click(importButton());
    fireEvent.click(screen.getByTestId(testIds.blockEditor.importMarkdownCancelButton));

    expect(onImport).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('goes back to the text from the warning', () => {
    renderModal();

    typeMarkdown('![x](a.png)');
    fireEvent.click(importButton());
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    expect(screen.getByTestId(testIds.blockEditor.importMarkdownInput)).toHaveValue('![x](a.png)');
  });

  it('loads a chosen markdown file into the text box', async () => {
    renderModal();
    const file = new File(['# From file\n\nBody'], 'guide.md', { type: 'text/markdown' });

    fireEvent.change(screen.getByTestId(testIds.blockEditor.importMarkdownFileInput), { target: { files: [file] } });

    await waitFor(() =>
      expect(screen.getByTestId(testIds.blockEditor.importMarkdownInput)).toHaveValue('# From file\n\nBody')
    );
  });

  it('rejects a file over 1 MB', async () => {
    renderModal();
    const file = new File(['x'], 'big.md', { type: 'text/markdown' });
    Object.defineProperty(file, 'size', { value: 2 * 1024 * 1024 });

    fireEvent.change(screen.getByTestId(testIds.blockEditor.importMarkdownFileInput), { target: { files: [file] } });

    expect(await screen.findByText('The file is larger than 1 MB.')).toBeInTheDocument();
  });
});
