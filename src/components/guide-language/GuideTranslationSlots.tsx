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
  const hasStale = (translation?.staleBlockIds.length ?? 0) > 0;
  const hasFallback = (translation?.fallbackBlockIds.length ?? 0) > 0;
  if (!translation || (!hasStale && !hasFallback)) {
    return null;
  }
  return (
    <TranslationNotice guideUrl={guideUrl} translation={translation} hasStale={hasStale} hasFallback={hasFallback} />
  );
}

interface TranslationNoticeProps {
  guideUrl?: string;
  translation: GuideTranslationAnnotation;
  hasStale: boolean;
  hasFallback: boolean;
}

function TranslationNotice({ guideUrl, translation, hasStale, hasFallback }: TranslationNoticeProps) {
  const styles = useStyles2(getStyles);
  const { enabled, applyOneShotOverride } = useGuideLanguage({
    canonicalLanguage: translation.canonicalLanguage,
    guideKey: guideUrl,
  });

  if (!enabled) {
    return null;
  }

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
          onClick={() => applyOneShotOverride(translation.canonicalLanguage, guideUrl)}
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
