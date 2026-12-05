import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Alert, Button, useStyles2 } from '@grafana/ui';

import { testIds } from '../../constants/testIds';
import { useGuideLanguage } from '../../hooks';
import type { GuideTranslationAnnotation } from '../../types/json-guide.types';

export type { GuideTranslationAnnotation };

export interface GuideTranslationSlotProps {
  guideUrl?: string;
  guideTitle?: string;
  availableTranslations?: readonly string[];
  translation?: GuideTranslationAnnotation;
}

export function GuideLanguageSlot(_props: GuideTranslationSlotProps): null {
  return null;
}

export function TranslationNoticeSlot({ guideUrl, translation }: GuideTranslationSlotProps) {
  // Held for every guide so "View in English" outlives the notice, which goes away once the canonical copy loads.
  const { enabled, applyOneShotOverride } = useGuideLanguage({
    canonicalLanguage: translation?.canonicalLanguage,
    guideKey: guideUrl,
  });
  const hasStale = (translation?.staleBlockIds.length ?? 0) > 0;
  const hasFallback = (translation?.fallbackBlockIds.length ?? 0) > 0;
  if (!enabled || !translation || (!hasStale && !hasFallback)) {
    return null;
  }
  return (
    <TranslationNotice
      hasStale={hasStale}
      hasFallback={hasFallback}
      onViewInEnglish={() => applyOneShotOverride(translation.canonicalLanguage, guideUrl)}
    />
  );
}

interface TranslationNoticeProps {
  hasStale: boolean;
  hasFallback: boolean;
  onViewInEnglish: () => void;
}

function TranslationNotice({ hasStale, hasFallback, onViewInEnglish }: TranslationNoticeProps) {
  const styles = useStyles2(getStyles);

  return (
    <div className={styles.container} data-testid={testIds.translationNotice.container}>
      <Alert
        title={
          hasStale
            ? t('translationNotice.staleTitle', 'Parts of this translation may be outdated')
            : t('translationNotice.fallbackTitle', 'Some sections are shown in English')
        }
        severity="info"
        className={styles.alert}
      >
        {hasStale && hasFallback && (
          <p className={styles.body}>{t('translationNotice.fallbackBody', 'Some sections are shown in English.')}</p>
        )}
        <Button
          size="sm"
          variant="secondary"
          data-testid={testIds.translationNotice.viewInEnglishButton}
          onClick={onViewInEnglish}
        >
          {t('translationNotice.viewInEnglish', 'View in English')}
        </Button>
      </Alert>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    width: '100%',
  }),
  alert: css({
    marginBottom: 0,
  }),
  body: css({
    margin: `0 0 ${theme.spacing(1)}`,
    fontSize: theme.typography.bodySmall.fontSize,
    lineHeight: theme.typography.bodySmall.lineHeight,
  }),
});
