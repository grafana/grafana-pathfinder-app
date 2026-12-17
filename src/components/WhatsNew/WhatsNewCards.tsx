import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { Button, Card, IconButton, useStyles2 } from '@grafana/ui';

import { testIds } from '../../constants/testIds';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import type { WhatsNewArea } from '../../lib/whats-new/areas';
import { selectWhatsNewEntries } from '../../lib/whats-new/eligibility';
import { loadWhatsNewEntries, type WhatsNewEntry } from '../../lib/whats-new/feed';
import { guideForWhatsNewEntry } from '../../lib/whats-new/guides';
import { dismissedGuids, dismissWhatsNewEntry, markWhatsNewSeen, readWhatsNewState } from '../../lib/whats-new/state';
import { isWhatsNewEnabled } from '../../utils/whats-new-enablement';

const INTERACTION_LOCATION = 'whats_new_card';

// The context panel remounts on every tab switch; count each entry once per page load.
const reportedImpressions = new Set<string>();

export function clearWhatsNewImpressionsForTests(): void {
  reportedImpressions.clear();
}

function eventProperties(entry: WhatsNewEntry, area: WhatsNewArea) {
  return {
    entry_id: entry.guid,
    content_title: entry.title,
    area: area.id,
    has_guide: guideForWhatsNewEntry(entry.guid) !== undefined,
    interaction_location: INTERACTION_LOCATION,
  };
}

interface WhatsNewCardsProps {
  currentPath: string;
  onOpenDocsPage: (url: string, title: string) => void;
}

export function WhatsNewCards({ currentPath, onOpenDocsPage }: WhatsNewCardsProps) {
  const [enabled] = useState(isWhatsNewEnabled);
  const [feed, setFeed] = useState<{ entries: WhatsNewEntry[]; loadedAt: number }>();
  const [dismissed, setDismissed] = useState(() => dismissedGuids(readWhatsNewState()));

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    void loadWhatsNewEntries().then((entries) => {
      if (!cancelled) {
        setFeed({ entries, loadedAt: Date.now() });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const selection = useMemo(
    () =>
      enabled && feed && feed.entries.length > 0
        ? selectWhatsNewEntries({ entries: feed.entries, path: currentPath, now: feed.loadedAt, dismissed })
        : undefined,
    [enabled, feed, currentPath, dismissed]
  );

  useEffect(() => {
    if (!selection || selection.entries.length === 0) {
      return;
    }
    for (const entry of selection.entries) {
      if (!reportedImpressions.has(entry.guid)) {
        reportedImpressions.add(entry.guid);
        reportAppInteraction(UserInteraction.WhatsNewCardShown, eventProperties(entry, selection.area));
      }
    }
    markWhatsNewSeen(selection.entries.map((entry) => entry.guid));
  }, [selection]);

  const handleDismiss = useCallback((entry: WhatsNewEntry, area: WhatsNewArea) => {
    dismissWhatsNewEntry(entry.guid);
    setDismissed((current) => new Set(current).add(entry.guid));
    reportAppInteraction(UserInteraction.WhatsNewCardDismissed, eventProperties(entry, area));
  }, []);

  const styles = useStyles2(getStyles);

  if (!selection || selection.entries.length === 0) {
    return null;
  }
  const { area } = selection;

  return (
    <section
      className={styles.container}
      aria-label={t('whatsNew.sectionLabel', "What's new")}
      data-testid={testIds.contextPanel.whatsNew}
    >
      <h3 className={styles.heading}>{t('whatsNew.heading', "What's new")}</h3>
      {selection.entries.map((entry) => {
        const guide = guideForWhatsNewEntry(entry.guid);
        const { docsUrl } = entry;
        return (
          <Card key={entry.guid} noMargin className={styles.card} data-testid={testIds.contextPanel.whatsNewCard}>
            <Card.Heading>{entry.title}</Card.Heading>
            {entry.description && <Card.Description>{entry.description}</Card.Description>}
            {(docsUrl || guide) && (
              <Card.Actions>
                {docsUrl && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="book-open"
                    onClick={() => {
                      reportAppInteraction(UserInteraction.WhatsNewReadClick, {
                        ...eventProperties(entry, area),
                        content_url: docsUrl,
                      });
                      onOpenDocsPage(docsUrl, entry.title);
                    }}
                  >
                    {t('whatsNew.read', 'Read')}
                  </Button>
                )}
                {guide && (
                  <Button
                    size="sm"
                    icon="play"
                    onClick={() => {
                      reportAppInteraction(UserInteraction.WhatsNewTryItClick, {
                        ...eventProperties(entry, area),
                        content_url: guide.url,
                      });
                      onOpenDocsPage(guide.url, guide.title);
                    }}
                  >
                    {t('whatsNew.tryIt', 'Try it')}
                  </Button>
                )}
              </Card.Actions>
            )}
            <Card.SecondaryActions>
              <IconButton
                name="times"
                size="sm"
                aria-label={t('whatsNew.dismissLabel', 'Dismiss: {{- title}}', { title: entry.title })}
                onClick={() => handleDismiss(entry, area)}
              />
            </Card.SecondaryActions>
          </Card>
        );
      })}
    </section>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    width: '100%',
  }),
  heading: css({
    margin: 0,
    ...theme.typography.base,
    fontWeight: theme.typography.fontWeightMedium,
  }),
  card: css({
    padding: theme.spacing(1.5),
  }),
});
