import React, { useLayoutEffect, useRef } from 'react';
import { css, cx } from '@emotion/css';
import type { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { IconButton, useStyles2 } from '@grafana/ui';
import { createPortal } from 'react-dom';

export interface ImagePreviewNavigation {
  controls: React.ReactNode;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
}

interface ImageLightboxProps {
  src: string;
  alt: string;
  trigger: HTMLButtonElement;
  onDismiss: () => void;
  navigation?: ImagePreviewNavigation;
}

export function ImageLightbox({ src, alt, trigger, onDismiss, navigation }: ImageLightboxProps) {
  const styles = useStyles2(getStyles);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pointerStartedOnBackdrop = useRef(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const style = dialog.ownerDocument.body.style;
    const overflow = ['overflow-x', 'overflow-y'].map((property) => ({
      property,
      value: style.getPropertyValue(property),
      priority: style.getPropertyPriority(property),
    }));

    dialog.showModal();
    closeRef.current?.focus();
    // Grafana can set body overflow with !important.
    style.setProperty('overflow', 'hidden', 'important');

    return () => {
      for (const { property, value, priority } of overflow) {
        style.setProperty(property, value, priority);
      }
      dialog.close();
      if (trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [trigger]);

  return createPortal(
    <dialog
      ref={dialogRef}
      className={cx('journey-image-modal', styles.dialog, navigation && styles.gallery)}
      aria-modal="true"
      aria-label={t('image-lightbox.title', 'Image preview')}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onDismiss();
        } else if (event.key === 'Tab') {
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (event.target === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        } else {
          navigation?.onKeyDown(event);
        }
      }}
      onPointerDown={(event) => {
        pointerStartedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && pointerStartedOnBackdrop.current) {
          onDismiss();
        }
        pointerStartedOnBackdrop.current = false;
      }}
    >
      <IconButton
        ref={closeRef}
        name="times"
        size="xl"
        className={styles.close}
        aria-label={t('image-lightbox.close', 'Close image')}
        onClick={onDismiss}
      />
      <img className={styles.image} src={src} alt={alt} />
      {navigation && <div className={styles.controls}>{navigation.controls}</div>}
    </dialog>,
    trigger.ownerDocument.body
  );
}

function getStyles(theme: GrafanaTheme2) {
  const closeSize = 44;

  return {
    dialog: css({
      // SVGs with only a viewBox need a definite width to size against.
      width: '100%',
      maxWidth: `calc(100% - ${theme.spacing(4)})`,
      margin: 'auto',
      padding: 0,
      background: 'transparent',
      border: 0,
      overflow: 'visible',
      '&::backdrop': { background: theme.components.overlay.background },
    }),
    gallery: css({
      '&[open]': {
        display: 'grid',
        gridTemplateRows: 'minmax(0, 1fr) auto',
        gap: theme.spacing(1),
        height: `calc(100dvh - ${2 * closeSize}px - ${theme.spacing(6)})`,
      },
      '& > img': { maxHeight: '100%' },
    }),
    controls: css({
      justifySelf: 'center',
      maxWidth: '100%',
      padding: theme.spacing(0, 2, 1),
      borderRadius: theme.shape.radius.default,
      background: theme.colors.background.primary,
    }),
    close: css({
      '&&': {
        position: 'fixed',
        insetBlockStart: theme.spacing(2),
        insetInlineEnd: theme.spacing(2),
        width: closeSize,
        height: closeSize,
        margin: 0,
        background: theme.colors.background.primary,
      },
    }),
    image: css({
      display: 'block',
      margin: 'auto',
      maxWidth: '100%',
      maxHeight: `calc(100dvh - ${2 * closeSize}px - ${theme.spacing(6)})`,
      borderRadius: theme.shape.radius.default,
      objectFit: 'contain',
    }),
  };
}
