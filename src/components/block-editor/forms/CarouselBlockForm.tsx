import React, { useRef, useState } from 'react';
import { arrayMove } from '@dnd-kit/sortable';
import { Button, Field, FieldSet, IconButton, Input, Stack, useStyles2 } from '@grafana/ui';
import { JsonCarouselItemSchema } from '../../../types/json-guide.schema';
import type { JsonCarouselItem } from '../../../types/json-guide.types';
import { testIds } from '../../../constants/testIds';
import { getBlockFormStyles } from '../block-editor.styles';
import type { BlockFormProps } from '../types';
import { carryOverUnownedFields } from './carry-over-fields';

const emptyImage: JsonCarouselItem = { src: '', alt: '' };

interface CarouselBlockFormProps extends BlockFormProps {
  inline?: boolean;
}

export function CarouselBlockForm({ initialData, onSubmit, onCancel, isEditing, inline }: CarouselBlockFormProps) {
  const styles = useStyles2(getBlockFormStyles);
  const initial = initialData?.type === 'carousel' ? initialData : undefined;
  const [drafts, setDrafts] = useState(() =>
    (initial?.items.length ? initial.items : [emptyImage]).map((image, key) => ({ key, image }))
  );
  const nextKey = useRef(drafts.length);

  const images = drafts.map((draft) => ({
    ...draft,
    srcValid: JsonCarouselItemSchema.shape.src.safeParse(draft.image.src.trim()).success,
    altValid: JsonCarouselItemSchema.shape.alt.safeParse(draft.image.alt).success,
  }));
  const isValid = images.length > 0 && images.every(({ srcValid, altValid }) => srcValid && altValid);

  function updateImage(key: number, changes: Partial<JsonCarouselItem>) {
    setDrafts((previous) =>
      previous.map((draft) => (draft.key === key ? { ...draft, image: { ...draft.image, ...changes } } : draft))
    );
  }

  function submit() {
    if (!isValid) {
      return;
    }
    onSubmit({
      ...carryOverUnownedFields(initial, ['type', 'items']),
      type: 'carousel',
      items: drafts.map(({ image: { src, alt, caption } }) => ({
        src: src.trim(),
        alt,
        ...(caption !== undefined && { caption }),
      })),
    });
  }

  const content = (
    <>
      {images.map(({ key, image, srcValid, altValid }, index) => {
        const srcError =
          image.src.length > 0 && !srcValid ? 'Enter an HTTP or HTTPS URL, or a relative path' : undefined;
        const altError = image.alt.length > 0 && !altValid ? 'Alt text must not be blank' : undefined;
        const imageNumber = index + 1;

        return (
          <FieldSet key={key} label={`Image ${imageNumber}`}>
            <Field
              label="Image URL"
              description="HTTP or HTTPS URL, or a path relative to the guide"
              required
              invalid={!!srcError}
              error={srcError}
            >
              <Input
                aria-required="true"
                value={image.src}
                onChange={(e) => updateImage(key, { src: e.currentTarget.value })}
                placeholder="https://example.com/image.png"
              />
            </Field>
            <Field
              label="Alt text"
              description="Describe the image for accessibility"
              required
              invalid={!!altError}
              error={altError}
            >
              <Input
                aria-required="true"
                value={image.alt}
                onChange={(e) => updateImage(key, { alt: e.currentTarget.value })}
              />
            </Field>
            <Field label="Caption" description="Optional text shown below the image">
              <Input
                value={image.caption ?? ''}
                onChange={(e) => updateImage(key, { caption: e.currentTarget.value || undefined })}
              />
            </Field>
            <Stack gap={1}>
              <IconButton
                name="arrow-up"
                type="button"
                tooltip={`Move image ${imageNumber} up`}
                disabled={index === 0}
                onClick={() => setDrafts((previous) => arrayMove(previous, index, index - 1))}
              />
              <IconButton
                name="arrow-down"
                type="button"
                tooltip={`Move image ${imageNumber} down`}
                disabled={index === drafts.length - 1}
                onClick={() => setDrafts((previous) => arrayMove(previous, index, index + 1))}
              />
              <IconButton
                name="trash-alt"
                type="button"
                variant="destructive"
                tooltip={`Remove image ${imageNumber}`}
                disabled={drafts.length === 1}
                onClick={() => setDrafts((previous) => previous.filter((draft) => draft.key !== key))}
              />
            </Stack>
          </FieldSet>
        );
      })}
      <div>
        <Button
          variant="secondary"
          size="sm"
          icon="plus"
          type="button"
          onClick={() => {
            const key = nextKey.current++;
            setDrafts((previous) => [...previous, { key, image: emptyImage }]);
          }}
        >
          Add image
        </Button>
      </div>
      <div className={inline ? undefined : styles.footer}>
        <Stack gap={1} justifyContent="flex-end">
          <Button
            variant="secondary"
            type="button"
            onClick={onCancel}
            data-testid={inline ? undefined : testIds.blockEditor.formCancelButton}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            type={inline ? 'button' : 'submit'}
            onClick={inline ? submit : undefined}
            disabled={!isValid}
          >
            {isEditing ? (inline ? 'Save' : 'Update block') : 'Add block'}
          </Button>
        </Stack>
      </div>
    </>
  );

  if (inline) {
    return (
      <div
        className={styles.form}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      >
        {content}
      </div>
    );
  }

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {content}
    </form>
  );
}
