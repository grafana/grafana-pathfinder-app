import React from 'react';
import { css } from '@emotion/css';
import { Card, useStyles2 } from '@grafana/ui';
import type { GrafanaTheme2 } from '@grafana/data';

import type { LearnDirectoryEntry } from '../../learn-presentation';

export interface LearnDirectoryProps {
  children?: React.ReactNode;
}

export function LearnDirectory({ children }: LearnDirectoryProps) {
  const styles = useStyles2(getStyles);
  return <ol className={styles.list}>{children}</ol>;
}

export function LearnDirectoryItem({ title, href, description, duration }: LearnDirectoryEntry) {
  return (
    <li>
      <Card href={href} noMargin>
        <Card.Heading>{title}</Card.Heading>
        {(description || duration) && (
          <Card.Description>
            {description && <p>{description}</p>}
            {duration && <p>{duration}</p>}
          </Card.Description>
        )}
      </Card>
    </li>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  list: css({
    '&&': {
      listStyle: 'none',
      margin: theme.spacing(2, 0),
      padding: 0,
      display: 'flex',
      flexDirection: 'column',
      gap: theme.spacing(1.5),
    },
    '&& > li': {
      margin: 0,
      lineHeight: 'inherit',
    },
    '&& p': {
      margin: theme.spacing(1, 0, 0),
      color: theme.colors.text.secondary,
      lineHeight: theme.typography.base.lineHeight,
    },
    '&& a, && a:hover': {
      color: 'inherit',
      textDecoration: 'none',
    },
  }),
});
