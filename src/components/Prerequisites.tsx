import React, { lazy, Suspense } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Alert, useStyles2 } from '@grafana/ui';
import { logger } from '../lib/logging';
import { retryChunkImport } from '../lib/retry-chunk-import';

const PrerequisiteMarkdown = lazy(() =>
  retryChunkImport(() => import('./PrerequisiteMarkdown')).catch((error) => {
    logger.exception(error, { source: 'Prerequisite markdown' });
    return { default: ({ label }: { label: string }) => label };
  })
);

interface Prerequisite {
  id: string;
  label: string;
  format?: unknown;
}

const containerClass = css`
  margin: 0 0 16px;
`;

const listClass = css`
  margin: 0;
  padding-left: 20px;
`;

function getPrerequisites(value: unknown): Prerequisite[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is Prerequisite =>
      item !== null &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      typeof item.label === 'string' &&
      item.id.length > 0 &&
      item.label.length > 0
  );
}

const getCompactStyles = (theme: GrafanaTheme2) => ({
  box: css({
    margin: theme.spacing(0, 0, 1),
    padding: theme.spacing(0.5, 1),
    border: `1px solid ${theme.colors.border.weak}`,
    borderLeft: `3px solid ${theme.colors.info.main}`,
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.primary,
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  title: css({ fontWeight: theme.typography.fontWeightMedium, color: theme.colors.text.primary }),
  list: css({ margin: 0, paddingLeft: theme.spacing(2) }),
});

export function Prerequisites({ prerequisites, compact = false }: { prerequisites: unknown; compact?: boolean }) {
  const compactStyles = useStyles2(getCompactStyles);
  const items = getPrerequisites(prerequisites);
  if (items.length === 0) {
    return null;
  }

  const list = items.map(({ id, label, format }) => (
    <li key={id}>
      {format === 'markdown' ? (
        <Suspense fallback={label}>
          <PrerequisiteMarkdown label={label} />
        </Suspense>
      ) : (
        label
      )}
    </li>
  ));

  if (compact) {
    return (
      <div className={compactStyles.box} role="note">
        <div className={compactStyles.title}>{t('learningCard.prerequisites', 'Prerequisites')}</div>
        <ul className={compactStyles.list} data-testid="prerequisites-list">
          {list}
        </ul>
      </div>
    );
  }

  return (
    <Alert className={containerClass} severity="info" title="Prerequisites" role="note">
      <ul className={listClass} data-testid="prerequisites-list">
        {list}
      </ul>
    </Alert>
  );
}
