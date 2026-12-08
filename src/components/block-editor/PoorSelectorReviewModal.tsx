/**
 * Asks the author to keep or drop one recorded step whose final selector scored poor.
 * Nothing about the selector or the choice leaves the browser.
 */

import React from 'react';
import { Button, Modal, useStyles2 } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';
import { analyzeSelectorString } from '../../lib/dom/selector-generator';
import { testIds } from '../../constants/testIds';
import type { RecordedStep } from '../../utils/devtools';

export interface PoorSelectorReviewModalProps {
  step: RecordedStep;
  /** One-based position among the flagged steps. */
  position: number;
  total: number;
  onKeep: () => void;
  onDrop: () => void;
}

export function PoorSelectorReviewModal({ step, position, total, onKeep, onDrop }: PoorSelectorReviewModalProps) {
  const styles = useStyles2(getStyles);
  const { warnings } = analyzeSelectorString(step.selector);

  return (
    <Modal
      title={`Weak selector (${position} of ${total})`}
      isOpen
      onDismiss={onKeep}
      closeOnEscape={false}
      closeOnBackdropClick={false}
    >
      <div data-testid={testIds.blockEditor.poorSelectorReview}>
        <p className={styles.text}>
          This recorded step may break when the page changes. Keep it to review the selector later, or drop it.
        </p>
        <p className={styles.text}>{step.description}</p>
        <code className={styles.selector}>{step.selector}</code>
        {warnings.length > 0 && (
          <ul className={styles.warnings}>
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
        <Modal.ButtonRow>
          <Button
            variant="destructive"
            fill="outline"
            onClick={onDrop}
            data-testid={testIds.blockEditor.poorSelectorDrop}
          >
            Drop step
          </Button>
          <Button variant="primary" onClick={onKeep} data-testid={testIds.blockEditor.poorSelectorKeep}>
            Keep step
          </Button>
        </Modal.ButtonRow>
      </div>
    </Modal>
  );
}

PoorSelectorReviewModal.displayName = 'PoorSelectorReviewModal';

const getStyles = (theme: GrafanaTheme2) => ({
  text: css({
    color: theme.colors.text.secondary,
    margin: theme.spacing(0, 0, 1.5, 0),
  }),
  selector: css({
    display: 'block',
    wordBreak: 'break-all',
    padding: theme.spacing(1),
    backgroundColor: theme.colors.background.secondary,
    borderRadius: theme.shape.radius.default,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  warnings: css({
    margin: theme.spacing(1.5, 0, 0, 2),
    color: theme.colors.warning.text,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
});
