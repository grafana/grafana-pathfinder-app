import React from 'react';
import { Alert } from '@grafana/ui';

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
  // role="note" keeps the callout from announcing itself: Alert defaults a warning to the assertive role="alert".
  return (
    <Alert severity={severity} title={title} role="note" data-learn-callout={calloutType}>
      {children}
    </Alert>
  );
}
