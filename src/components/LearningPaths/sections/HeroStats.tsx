import React from 'react';
import { t, Trans } from '@grafana/i18n';

import type { getMyLearningStyles } from '../MyLearningTab.styles';

interface HeroStatsProps {
  guidesCompleted: number;
  pathsCompleted?: number;
  streakDays: number;
  styles: ReturnType<typeof getMyLearningStyles>;
}

export function HeroStats({ guidesCompleted, pathsCompleted = 0, streakDays, styles }: HeroStatsProps) {
  const guidesLabel =
    guidesCompleted === 1
      ? t('myLearning.summaryOneGuide', '1 guide')
      : t('myLearning.summaryGuides', '{{count}} guides', { count: guidesCompleted });
  const pathsLabel =
    pathsCompleted === 1
      ? t('myLearning.summaryOnePath', '1 learning path')
      : t('myLearning.summaryPaths', '{{count}} learning paths', { count: pathsCompleted });
  return (
    <p className={styles.learningSummary}>
      <Trans
        i18nKey="myLearning.learningSummary"
        values={{ guidesCompleted, pathsCompleted, streakDays, guidesLabel, pathsLabel }}
      >
        Your learning altitude is <strong>Fundamentals</strong>. You’ve completed <strong>{'{{guidesLabel}}'}</strong>
        {', '}
        <strong>{'{{pathsLabel}}'}</strong>, and you’re on a <strong>{'{{streakDays}}'}-day streak</strong>.
      </Trans>
    </p>
  );
}
