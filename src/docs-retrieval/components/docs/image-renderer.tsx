import React, { useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { useStyles2 } from '@grafana/ui';
import { logger } from '../../../lib/logging';
import { ImageLightbox, type ImagePreviewNavigation } from './image-lightbox';
import { resolveAssetUrl } from './resolve-asset-url';

export interface ImageRendererProps {
  src?: string;
  dataSrc?: string;
  alt?: string;
  width?: string | number;
  height?: string | number;
  className?: string;
  baseUrl: string;
  title?: string;
  onClick?: () => void;
  insideControl?: boolean;
  previewNavigation?: ImagePreviewNavigation;
  [key: string]: any;
}

export function ImageRenderer({
  src,
  dataSrc,
  alt,
  width,
  height,
  className,
  baseUrl,
  title,
  onClick,
  insideControl,
  previewNavigation,
  ...props
}: ImageRendererProps) {
  const triggerStyle = useStyles2(getTriggerStyle);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [thumbnailFallback, setThumbnailFallback] = useState<{ src: string; width: number } | null>(null);
  const resolvedSrc = useMemo(() => {
    // Handle both camelCase dataSrc and kebab-case data-src
    const imgSrc = src || dataSrc || (props as any)['data-src'];
    if (!imgSrc) {
      logger.error('ImageRenderer: No image source found', {
        src,
        dataSrc,
        'data-src': (props as any)['data-src'],
      });
      return undefined;
    }

    return resolveAssetUrl(imgSrc, baseUrl);
  }, [src, dataSrc, baseUrl, props]);

  const fallbackWidth =
    thumbnailFallback !== null && thumbnailFallback.src === resolvedSrc ? thumbnailFallback.width : undefined;
  const image = (
    <img
      src={resolvedSrc}
      alt={alt || ''}
      title={title || alt}
      width={width}
      height={height}
      className={`content-image${className ? ` ${className}` : ''}`}
      onClick={onClick}
      {...props}
      style={fallbackWidth ? { ...props.style, width: fallbackWidth } : props.style}
      onLoad={(event) => {
        props.onLoad?.(event);
        const element = event.currentTarget;
        if (resolvedSrc && !insideControl && element.getBoundingClientRect().width === 0 && element.naturalWidth > 0) {
          setThumbnailFallback({ src: resolvedSrc, width: element.naturalWidth });
        }
      }}
    />
  );

  if (!resolvedSrc || insideControl) {
    return image;
  }

  const label = alt
    ? t('image-lightbox.enlarge-with-alt', 'Enlarge image: {{alt}}', { alt })
    : t('image-lightbox.enlarge', 'Enlarge image');

  return (
    <>
      <button
        type="button"
        className={cx('journey-image-trigger', triggerStyle)}
        style={fallbackWidth ? { width: 'max-content' } : undefined}
        aria-haspopup="dialog"
        aria-label={label}
        onClick={(event) => setTrigger(event.currentTarget)}
      >
        {image}
      </button>
      {trigger && (
        <ImageLightbox
          src={resolvedSrc}
          alt={alt ?? ''}
          trigger={trigger}
          onDismiss={() => setTrigger(null)}
          navigation={previewNavigation}
        />
      )}
    </>
  );
}

function getTriggerStyle(theme: GrafanaTheme2) {
  return css({
    display: 'block',
    maxWidth: '100%',
    margin: '0 auto',
    padding: 0,
    background: 'none',
    border: 0,
    borderRadius: theme.shape.radius.default,
    cursor: 'zoom-in',
    '&:focus-visible': { outline: `2px solid ${theme.colors.primary.main}`, outlineOffset: 2 },
  });
}
