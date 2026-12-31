import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Combobox,
  type ComboboxOption,
  EmptyState,
  Icon,
  InlineField,
  Input,
  RadioButtonGroup,
  Spinner,
  Tooltip,
  useStyles2,
} from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { css } from '@emotion/css';
import { LearningContentCard } from '../LearningContentCard/LearningContentCard';
import { getLearningTopicMetadata } from '../LearningContentCard/learning-topic-visual';
import { filterLibrary } from '../../lib/package-catalog';
import { CATALOG_BATCH_SIZE, type LibraryFilters, type LibraryGuide } from '../../types/package-catalog.types';

const NO_FILTERS: LibraryFilters = { query: '', format: 'all', topic: '', status: 'all' };

export interface GuideLibraryBrowserProps {
  guides: LibraryGuide[];
  isLoading: boolean;
  /** A resource name, like `deletingGuide`. */
  loadingGuide: string | null;
  deletingGuide: string | null;
  onLoad: (guide: LibraryGuide) => void;
  onDelete: (guide: LibraryGuide) => void;
}

const getStyles = (theme: GrafanaTheme2) => ({
  filters: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(2, 0, 1),
  }),
  search: css({
    flex: '1 1 240px',
    minWidth: 0,
  }),
  filter: css({
    margin: 0,
  }),
  resultRow: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.spacing(1),
    paddingBottom: theme.spacing(1),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  results: css({
    flex: '1 1 auto',
    minHeight: 200,
    overflowY: 'auto',
  }),
  grid: css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
    gap: theme.spacing(1.5),
    margin: 0,
    padding: 0,
    listStyle: 'none',
  }),
  item: css({
    display: 'flex',
    alignItems: 'flex-start',
    gap: theme.spacing(0.5),
    minWidth: 0,
  }),
  meta: css({
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: theme.spacing(2),
    overflowWrap: 'anywhere',
  }),
  pagination: css({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(2, 0),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
});

function topicLabel(topic: string): string {
  const name = topic.replace(/-+/g, ' ').trim() || 'uncategorized';
  return getLearningTopicMetadata(name).label ?? name.charAt(0).toUpperCase() + name.slice(1);
}

const topicOptionCache = new Map<string, ComboboxOption>();

/** Combobox drops typed text when the selected option becomes a new object, so each topic keeps one. */
function topicOption(value: string): ComboboxOption {
  const option = topicOptionCache.get(value) ?? {
    value,
    label: value || t('packageBrowser.allTopics', 'All topics'),
  };
  topicOptionCache.set(value, option);
  return option;
}

/** Combobox applies the selected option's index to the typed matches too, so only the first is safe. */
function selectedFirst<T extends string>(options: Array<ComboboxOption<T>>, selected: T) {
  return [...options].sort((a, b) => Number(b.value === selected) - Number(a.value === selected));
}

function StatusBadge({ status }: Pick<LibraryGuide, 'status'>) {
  return status === 'published' ? (
    <Tooltip content={t('guideLibrary.publishedTooltip', 'Published and visible to users')}>
      <Badge text={t('guideLibrary.published', 'Published')} color="green" icon="cloud-upload" />
    </Tooltip>
  ) : (
    <Tooltip content={t('guideLibrary.draftTooltip', 'Saved to library but not published to users')}>
      <Badge text={t('guideLibrary.draft', 'Draft')} color="blue" icon="circle" />
    </Tooltip>
  );
}

/** Mount only while the library is open: its filters are meant to reset with each opening. */
export function GuideLibraryBrowser({
  guides,
  isLoading,
  loadingGuide,
  deletingGuide,
  onLoad,
  onDelete,
}: GuideLibraryBrowserProps) {
  const styles = useStyles2(getStyles);
  const id = useId();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [visibleCount, setVisibleCount] = useState(CATALOG_BATCH_SIZE);
  const busy = isLoading || loadingGuide !== null || deletingGuide !== null;
  const resultsRef = useRef<HTMLDivElement>(null);

  const topicLabels = useMemo(
    () => new Map([...new Set(guides.map((guide) => guide.topic))].map((topic) => [topic, topicLabel(topic)])),
    [guides]
  );
  const topics = useMemo(() => [...new Set(topicLabels.values())].sort((a, b) => a.localeCompare(b)), [topicLabels]);
  const update = (patch: Partial<LibraryFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setVisibleCount(CATALOG_BATCH_SIZE);
  };
  // Deleting or editing guides can empty the selected topic, which then has no option left to clear it from.
  if (filters.topic && !topics.includes(filters.topic)) {
    update({ topic: '' });
  }
  useLayoutEffect(() => {
    if (resultsRef.current) {
      resultsRef.current.scrollTop = 0;
    }
  }, [filters]);
  const formatOptions = useMemo(
    () =>
      selectedFirst<LibraryFilters['format']>(
        [
          { value: 'all', label: t('packageBrowser.allFormats', 'All formats') },
          { value: 'guide', label: t('packageBrowser.guides', 'Guides') },
          { value: 'path', label: t('packageBrowser.paths', 'Learning paths') },
        ],
        filters.format
      ),
    [filters.format]
  );
  const topicOptions = useMemo(
    () => selectedFirst(['', ...topics].map(topicOption), filters.topic),
    [topics, filters.topic]
  );
  const results = useMemo(
    () => filterLibrary(guides, filters, (topic) => topicLabels.get(topic) ?? topic),
    [guides, filters, topicLabels]
  );

  return (
    <>
      <div className={styles.filters}>
        <div className={styles.search}>
          <Input
            aria-label={t('packageBrowser.searchLabel', 'Search guides and learning paths')}
            value={filters.query}
            prefix={<Icon name="search" />}
            placeholder={t('packageBrowser.pageSearchPlaceholder', 'Search')}
            onChange={(event) => update({ query: event.currentTarget.value })}
          />
        </div>
        <RadioButtonGroup<LibraryFilters['status']>
          aria-label={t('packageBrowser.status', 'Status')}
          options={[
            { value: 'all', label: t('packageBrowser.allStatus', 'All') },
            { value: 'draft', label: t('guideLibrary.draft', 'Draft') },
            { value: 'published', label: t('guideLibrary.published', 'Published') },
          ]}
          value={filters.status}
          onChange={(status) => update({ status })}
        />
        <InlineField className={styles.filter} label={t('packageBrowser.format', 'Format')} htmlFor={`${id}-format`}>
          <Combobox<LibraryFilters['format']>
            id={`${id}-format`}
            width="auto"
            minWidth={12}
            maxWidth={24}
            value={filters.format}
            options={formatOptions}
            onChange={(option) => update({ format: option?.value ?? 'all' })}
          />
        </InlineField>
        <InlineField className={styles.filter} label={t('packageBrowser.topic', 'Topic')} htmlFor={`${id}-topic`}>
          <Combobox
            id={`${id}-topic`}
            width="auto"
            minWidth={12}
            maxWidth={24}
            value={filters.topic}
            options={topicOptions}
            onChange={(option) => update({ topic: option?.value ?? '' })}
          />
        </InlineField>
      </div>
      <div className={styles.resultRow}>
        <span role="status" aria-live="polite">
          {t('guideLibrary.results', '{{count}} results', {
            count: results.length,
            defaultValue_one: '{{count}} result',
          })}{' '}
          {isLoading && <Spinner inline />}
        </span>
        <Button size="sm" variant="secondary" onClick={() => update(NO_FILTERS)}>
          {t('packageBrowser.clear', 'Clear filters')}
        </Button>
      </div>
      <div ref={resultsRef} className={styles.results}>
        {results.length === 0 ? (
          <EmptyState variant="not-found" message={t('packageBrowser.noResults', 'No guides match these filters')}>
            {t('packageBrowser.noResultsDescription', 'Clear the filters or try another search.')}
          </EmptyState>
        ) : (
          <>
            <ul className={styles.grid}>
              {results.slice(0, visibleCount).map((guide) => (
                <li key={guide.key} className={styles.item}>
                  <LearningContentCard
                    title={guide.title}
                    kind={guide.format}
                    topic={guide.topic}
                    description={guide.description}
                    badges={<StatusBadge status={guide.status} />}
                    effort={
                      <span className={styles.meta}>
                        <span>{guide.resourceName}</span>
                        {guide.creationTimestamp && <span>{new Date(guide.creationTimestamp).toLocaleString()}</span>}
                      </span>
                    }
                    actionLabel={t('guideLibrary.load', 'Load')}
                    // Must not return the load's promise: the card locks itself on one, and a cancelled read can hang.
                    onLaunch={() => onLoad(guide)}
                    launching={loadingGuide === guide.resourceName}
                    launchDisabled={busy}
                    actionTooltip={t('guideLibrary.loadTooltip', 'Load guide for editing')}
                  />
                  <Button
                    variant="destructive"
                    fill="text"
                    size="sm"
                    icon={deletingGuide === guide.resourceName ? 'spinner' : 'trash-alt'}
                    aria-label={t('guideLibrary.deleteGuide', 'Delete {{- title}} ({{- name}})', {
                      title: guide.title,
                      name: guide.resourceName,
                    })}
                    tooltip={t('guideLibrary.deleteTooltip', 'Delete guide')}
                    onClick={() => onDelete(guide)}
                    disabled={busy}
                  />
                </li>
              ))}
            </ul>
            {results.length > visibleCount && (
              <div className={styles.pagination}>
                <span>
                  {t('packageBrowser.showing', 'Showing {{shown}} of {{total}} results', {
                    shown: visibleCount,
                    total: results.length,
                  })}
                </span>
                <Button variant="secondary" onClick={() => setVisibleCount((current) => current + CATALOG_BATCH_SIZE)}>
                  {t('packageBrowser.showMore', 'Show more')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
