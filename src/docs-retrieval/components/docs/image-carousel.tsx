import React, { useState } from 'react';
import { css } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { IconButton, useStyles2 } from '@grafana/ui';
import type { JsonCarouselBlock } from '../../../types/json-guide.types';
import { ImageRenderer } from './image-renderer';

interface ImageCarouselProps {
  id?: string;
  items: JsonCarouselBlock['items'];
  baseUrl: string;
}

export function ImageCarousel({ id, items, baseUrl }: ImageCarouselProps) {
  const styles = useStyles2(getStyles);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const lastIndex = items.length - 1;
  const activeIndex = Math.min(selectedIndex, lastIndex);
  const item = items[activeIndex];
  if (!item) {
    return null;
  }

  const moveBy = (offset: number) => {
    setSelectedIndex((index) => Math.max(0, Math.min(Math.min(index, lastIndex) + offset, lastIndex)));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    // A portal's key events must not also move the inline carousel.
    if (!event.currentTarget.contains(event.target as Node)) {
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      moveBy(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };

  const hasNavigation = items.length > 1;
  const position = { position: activeIndex + 1, total: items.length };
  const indicator = hasNavigation ? t('image-carousel.position', '{{position}} of {{total}}', position) : '';
  const imageDescription = item.alt || item.caption;

  const controls = hasNavigation && (
    <div className={styles.navigation}>
      {/* Keep the focused control in the tab order when it reaches a boundary. */}
      <IconButton
        name="angle-left"
        aria-label={t('image-carousel.previous', 'Previous image')}
        aria-disabled={activeIndex === 0 || undefined}
        onClick={activeIndex === 0 ? undefined : () => moveBy(-1)}
        className={styles.navigationButton}
      />
      <span aria-hidden="true">{indicator}</span>
      <span className={styles.announcement} role="status" aria-live="polite" aria-atomic="true">
        {imageDescription
          ? t('image-carousel.announcement', 'Image {{position}} of {{total}}: {{- description}}', {
              ...position,
              description: imageDescription,
            })
          : indicator}
      </span>
      <IconButton
        name="angle-right"
        aria-label={t('image-carousel.next', 'Next image')}
        aria-disabled={activeIndex === lastIndex || undefined}
        onClick={activeIndex === lastIndex ? undefined : () => moveBy(1)}
        className={styles.navigationButton}
      />
    </div>
  );

  return (
    <div
      id={id}
      className={styles.carousel}
      role={hasNavigation ? 'group' : undefined}
      aria-label={hasNavigation ? t('image-carousel.label', 'Image carousel') : undefined}
      tabIndex={hasNavigation ? 0 : undefined}
      onKeyDown={hasNavigation ? handleKeyDown : undefined}
      data-guide-component="carousel"
    >
      <figure className={styles.figure}>
        <ImageRenderer
          src={item.src}
          alt={item.alt}
          baseUrl={baseUrl}
          className={styles.image}
          previewNavigation={
            hasNavigation
              ? {
                  controls: (
                    <>
                      {controls}
                      {item.caption && <p className={styles.caption}>{item.caption}</p>}
                    </>
                  ),
                  onKeyDown: handleKeyDown,
                }
              : undefined
          }
        />
        {item.caption && <figcaption className={styles.caption}>{item.caption}</figcaption>}
      </figure>
      {controls}
    </div>
  );
}

function getStyles(theme: GrafanaTheme2) {
  return {
    carousel: css({
      maxWidth: '100%',
      '&:focus-visible': { outline: `2px solid ${theme.colors.primary.main}`, outlineOffset: 2 },
    }),
    figure: css({ margin: 0 }),
    image: css({ display: 'block', maxWidth: '100%', height: 'auto' }),
    caption: css({
      marginTop: theme.spacing(1),
      textAlign: 'center',
      overflowWrap: 'anywhere',
      color: theme.colors.text.secondary,
    }),
    navigation: css({
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing(1),
      marginTop: theme.spacing(1),
      color: theme.colors.text.secondary,
    }),
    navigationButton: css({
      minWidth: 32,
      minHeight: 32,
      '&[aria-disabled="true"]': { color: theme.colors.action.disabledText, cursor: 'not-allowed' },
    }),
    announcement: css({
      position: 'absolute',
      width: 1,
      height: 1,
      overflow: 'hidden',
      clipPath: 'inset(50%)',
      whiteSpace: 'nowrap',
    }),
  };
}
