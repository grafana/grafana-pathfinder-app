/**
 * Guide Library Modal
 *
 * Lists the private guides from the slim catalogue and reads the full guide only when loaded for editing
 */

import React, { useMemo, useRef, useState } from 'react';
import { Modal, Button, useStyles2, Spinner, Alert } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { t } from '@grafana/i18n';
import { css } from '@emotion/css';
import type { JsonGuide } from './types';
import { ConfirmModal, AlertModal } from './NotificationModals';
import { formatPath } from '../../validation/errors';
import { decodeAppPlatformGuideBlocks } from '../../types/app-platform-guide-compat';
import type { CustomGuideRepositoryEntry } from '../../lib/custom-guide-repository-client';
import { libraryCatalog } from '../../lib/package-catalog';
import type { LibraryGuide } from '../../types/package-catalog.types';
import { GuideLibraryBrowser } from './GuideLibraryBrowser';

/** A stored guide as read for loading; `blocks` is unknown because a stored guide can be malformed. */
export interface StoredGuide {
  metadata: { name: string; [key: string]: unknown };
  spec: {
    id: string;
    title: string;
    schemaVersion?: string;
    blocks?: unknown;
    status?: 'draft' | 'published';
    manifest?: Record<string, unknown>;
  };
}

export interface GuideLibraryModalProps {
  isOpen: boolean;
  onClose: () => void;
  guides: CustomGuideRepositoryEntry[];
  isLoading: boolean;
  error: string | null;
  /** Resolves undefined only when the guide no longer exists. */
  readGuide: (resourceName: string) => Promise<StoredGuide | undefined>;
  /** `stored` is the resource the guide was decoded from, so the save flow knows its status and version. */
  onLoadGuide: (guide: JsonGuide, resourceName: string, stored: StoredGuide) => void;
  onDeleteGuide: (resourceName: string) => Promise<void>;
  onRefresh: () => void;
}

const getStyles = (theme: GrafanaTheme2) => ({
  modal: css({
    width: '1100px',
    maxWidth: '95vw',
  }),
  // The results scroll, not the modal, so search and filters stay in reach.
  modalContent: css({
    display: 'flex',
    flexDirection: 'column',
  }),
  header: css({
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: theme.spacing(2),
    paddingBottom: theme.spacing(2),
    borderBottom: `1px solid ${theme.colors.border.weak}`,
  }),
  alert: css({
    marginTop: theme.spacing(2),
    flexShrink: 0,
  }),
  emptyState: css({
    textAlign: 'center',
    padding: theme.spacing(4),
    color: theme.colors.text.secondary,
  }),
  emptyStateIcon: css({
    fontSize: '48px',
    marginBottom: theme.spacing(2),
  }),
  loadingState: css({
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing(4),
  }),
});

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : t('guideLibrary.unknownError', 'Unknown error');

/**
 * Modal for browsing and loading guides from the backend
 */
export function GuideLibraryModal({
  isOpen,
  onClose,
  guides,
  isLoading,
  error,
  readGuide,
  onLoadGuide,
  onDeleteGuide,
  onRefresh,
}: GuideLibraryModalProps) {
  const styles = useStyles2(getStyles);
  const [deletingGuide, setDeletingGuide] = useState<string | null>(null);
  const [loadingGuide, setLoadingGuide] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [guideToDelete, setGuideToDelete] = useState<LibraryGuide | null>(null);
  const library = useMemo(() => libraryCatalog(guides), [guides]);

  // The modal stays mounted while closed, so dismissing it must cancel a read still in flight, synchronously:
  // landing later, that read would replace whatever the author has edited since.
  const loadToken = useRef(0);
  const handleClose = () => {
    loadToken.current++;
    setLoadingGuide(null);
    onClose();
  };

  const handleLoadGuide = async ({ resourceName }: LibraryGuide) => {
    const token = ++loadToken.current;
    setLoadingGuide(resourceName);
    try {
      const stored = await readGuide(resourceName);
      if (token !== loadToken.current) {
        return;
      }
      if (!stored) {
        setLoadError(
          t('guideLibrary.loadNotFound', 'Cannot load guide: "{{- name}}" was not found on the server', {
            name: resourceName,
          })
        );
        return;
      }
      loadStoredGuide(stored);
    } catch (error) {
      if (token === loadToken.current) {
        setLoadError(errorMessage(error));
      }
    } finally {
      // A cancelled read must not clear the spinner of a load started after it.
      if (token === loadToken.current) {
        setLoadingGuide(null);
      }
    }
  };

  const loadStoredGuide = (backendGuide: StoredGuide) => {
    if (!backendGuide.spec.blocks || !Array.isArray(backendGuide.spec.blocks)) {
      setLoadError(t('guideLibrary.loadInvalidBlocks', 'Cannot load guide: missing or invalid blocks array'));
      return;
    }
    if (!backendGuide.spec.title) {
      setLoadError(t('guideLibrary.loadMissingTitle', 'Cannot load guide: missing title'));
      return;
    }

    const decoded = decodeAppPlatformGuideBlocks(backendGuide.spec.blocks, 'editor');
    if (!decoded.ok) {
      const issue = decoded.issues[0];
      const path = formatPath([
        'blocks',
        ...(issue?.path ?? []).map((key) => (typeof key === 'number' ? key : String(key))),
      ]);
      setLoadError(
        t('guideLibrary.loadInvalidBlock', 'Cannot load guide: {{- path}}: {{- reason}}', {
          path,
          reason: issue?.message ?? t('guideLibrary.invalidBlocks', 'invalid blocks'),
        })
      );
      return;
    }

    const guide: JsonGuide = {
      id: backendGuide.spec.id,
      title: backendGuide.spec.title,
      schemaVersion: backendGuide.spec.schemaVersion || '1.0',
      blocks: decoded.blocks,
    };
    onLoadGuide(guide, backendGuide.metadata.name, backendGuide);
    onClose();
  };

  const confirmDelete = async () => {
    if (!guideToDelete) {
      return;
    }
    const { resourceName } = guideToDelete;
    setGuideToDelete(null);
    setDeletingGuide(resourceName);
    try {
      await onDeleteGuide(resourceName);
    } catch (error) {
      setDeleteError(errorMessage(error));
    } finally {
      setDeletingGuide(null);
    }
  };

  return (
    <Modal
      title={t('guideLibrary.title', 'Guide library')}
      isOpen={isOpen}
      onDismiss={handleClose}
      className={styles.modal}
      contentClassName={styles.modalContent}
    >
      <div className={styles.header}>
        <span>
          {t(
            'guideLibrary.description',
            'These guides are stored privately in your Grafana instance. Published guides are visible to users in the interactive learning side panel.'
          )}
        </span>
        <Button variant="secondary" size="sm" icon="sync" onClick={onRefresh}>
          {t('guideLibrary.refresh', 'Refresh')}
        </Button>
      </div>

      {error && (
        <Alert className={styles.alert} severity="error" title={t('guideLibrary.listError', 'Error loading guides')}>
          {error}
        </Alert>
      )}

      {library.length > 0 ? (
        <GuideLibraryBrowser
          guides={library}
          isLoading={isLoading}
          loadingGuide={loadingGuide}
          deletingGuide={deletingGuide}
          onLoad={(guide) => void handleLoadGuide(guide)}
          onDelete={setGuideToDelete}
        />
      ) : isLoading ? (
        <div className={styles.loadingState}>
          <Spinner size="lg" />
        </div>
      ) : (
        !error && (
          <div className={styles.emptyState}>
            <div className={styles.emptyStateIcon}>📚</div>
            <p>{t('guideLibrary.empty', 'No guides in library.')}</p>
            <p>{t('guideLibrary.emptyHint', 'Use “Save” in the editor to save your first guide.')}</p>
          </div>
        )
      )}

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={guideToDelete !== null}
        title={t('guideLibrary.deleteConfirmTitle', 'Delete guide?')}
        message={
          <>
            <p>
              {t('guideLibrary.deleteConfirm', 'Are you sure you want to delete "{{- title}}" ({{- name}})?', {
                title: guideToDelete?.title ?? '',
                name: guideToDelete?.resourceName ?? '',
              })}
            </p>
            <p style={{ marginTop: '8px', fontSize: '0.9em', color: '#888' }}>
              {t('guideLibrary.deleteIrreversible', 'This action cannot be undone.')}
            </p>
          </>
        }
        variant="destructive"
        confirmText={t('guideLibrary.delete', 'Delete')}
        cancelText={t('guideLibrary.cancel', 'Cancel')}
        onConfirm={confirmDelete}
        onCancel={() => setGuideToDelete(null)}
      />

      {/* Delete Error Modal */}
      <AlertModal
        isOpen={deleteError !== null}
        title={t('guideLibrary.deleteFailed', 'Failed to delete guide')}
        message={deleteError ?? ''}
        severity="error"
        buttonText={t('guideLibrary.ok', 'OK')}
        onClose={() => setDeleteError(null)}
      />

      {/* Load Error Modal */}
      <AlertModal
        isOpen={loadError !== null}
        title={t('guideLibrary.loadFailed', 'Failed to load guide')}
        message={loadError ?? ''}
        severity="error"
        buttonText={t('guideLibrary.ok', 'OK')}
        onClose={() => setLoadError(null)}
      />
    </Modal>
  );
}
