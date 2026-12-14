import React, { useMemo, useRef, useState } from 'react';
import { Alert, Button, Modal, TextArea, useStyles2 } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';
import type { JsonBlock } from './types';
import { convertMarkdownToBlocks } from './utils/markdown-import';
import { MAX_FILE_SIZE, readFileAsText } from './utils/block-import';
import { testIds } from '../../constants/testIds';

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(2),
  }),
  textArea: css({
    ...theme.typography.sm,
    fontFamily: theme.typography.fontFamilyMonospace,
  }),
  hint: css({
    ...theme.typography.sm,
    color: theme.colors.text.secondary,
  }),
  hiddenInput: css({
    display: 'none',
  }),
  footer: css({
    display: 'flex',
    justifyContent: 'flex-end',
    gap: theme.spacing(1),
  }),
  fileButton: css({
    marginRight: 'auto',
  }),
});

export interface ImportMarkdownModalProps {
  isOpen: boolean;
  onImport: (blocks: JsonBlock[]) => void;
  onClose: () => void;
}

export function ImportMarkdownModal({ isOpen, onImport, onClose }: ImportMarkdownModalProps) {
  const styles = useStyles2(getStyles);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [markdown, setMarkdown] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [isReviewing, setIsReviewing] = useState(false);

  const isTooLong = markdown.length > MAX_FILE_SIZE;
  const result = useMemo(
    () => (isTooLong ? { blocks: [], issues: [] } : convertMarkdownToBlocks(markdown)),
    [markdown, isTooLong]
  );
  const blockCount = result.blocks.length;

  const close = () => {
    setMarkdown('');
    setFileError(null);
    setIsReviewing(false);
    onClose();
  };

  const insert = () => {
    onImport(result.blocks);
    close();
  };

  const handleImportClick = () => {
    if (result.issues.length > 0 && !isReviewing) {
      setIsReviewing(true);
      return;
    }
    insert();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) {
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      setFileError('The file is larger than 1 MB.');
      return;
    }
    try {
      setMarkdown(await readFileAsText(file));
      setFileError(null);
      setIsReviewing(false);
    } catch {
      setFileError('The file could not be read.');
    }
  };

  return (
    <Modal title="Import markdown" isOpen={isOpen} onDismiss={close}>
      <div className={styles.container} data-testid={testIds.blockEditor.importMarkdownModal}>
        {isReviewing ? (
          <Alert title="Some content will not import cleanly" severity="warning">
            <ul>
              {result.issues.map((issue) => (
                <li key={issue.kind}>{issue.message}</li>
              ))}
            </ul>
          </Alert>
        ) : (
          <>
            <TextArea
              value={markdown}
              onChange={(e) => setMarkdown(e.currentTarget.value)}
              placeholder="Paste CommonMark text here"
              aria-label="Markdown to import"
              className={styles.textArea}
              rows={14}
              data-testid={testIds.blockEditor.importMarkdownInput}
            />
            <div className={styles.hint}>
              {isTooLong
                ? 'The text is longer than 1 MB. Import a smaller part at a time.'
                : blockCount > 0
                  ? `${blockCount} markdown block${blockCount === 1 ? '' : 's'} will be added after your existing content.`
                  : result.issues.some((issue) => issue.kind === 'frontmatter')
                    ? 'Only front matter was found, and front matter is not imported.'
                    : 'Each heading starts a new markdown block. Blocks are added after your existing content.'}
            </div>
            {fileError && <Alert title={fileError} severity="error" />}
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              onChange={handleFileChange}
              className={styles.hiddenInput}
              aria-hidden="true"
              data-testid={testIds.blockEditor.importMarkdownFileInput}
            />
          </>
        )}

        <div className={styles.footer}>
          {isReviewing ? (
            <Button variant="secondary" onClick={() => setIsReviewing(false)} className={styles.fileButton}>
              Back
            </Button>
          ) : (
            <Button
              variant="secondary"
              icon="upload"
              onClick={() => fileInputRef.current?.click()}
              className={styles.fileButton}
            >
              Choose file
            </Button>
          )}
          <Button variant="secondary" onClick={close} data-testid={testIds.blockEditor.importMarkdownCancelButton}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleImportClick}
            disabled={blockCount === 0}
            data-testid={testIds.blockEditor.importMarkdownButton}
          >
            {isReviewing ? 'Import anyway' : 'Import'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
