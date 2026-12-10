import React from 'react';
import { css } from '@emotion/css';
import { Alert, useStyles2 } from '@grafana/ui';

import type { LearnCalloutSeverity } from '../../learn-presentation';

export interface LearnCalloutProps {
  /** The label as published; it titles the alert. */
  title: string;
  severity: LearnCalloutSeverity;
  /** The recognized label, or 'custom' for any other; kept as a hook for tests and styling. */
  calloutType: string;
  children?: React.ReactNode;
}

export function LearnCallout({ title, severity, calloutType, children }: LearnCalloutProps) {
  const styles = useStyles2(getStyles);
  // role="note" keeps the callout from announcing itself: Alert defaults a warning to the assertive role="alert".
  return (
    <Alert className={styles.alert} severity={severity} title={title} role="note" data-learn-callout={calloutType}>
      {children}
    </Alert>
  );
}

const getStyles = () => ({
  alert: css({
    '&& p': {
      color: 'inherit',
    },
    '&& p:last-child': {
      marginBottom: 0,
    },
  }),
});
