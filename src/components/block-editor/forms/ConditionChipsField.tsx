import React, { useCallback, useMemo, useState } from 'react';
import { Button, Combobox, Field, Icon, Input, TextArea, Tooltip, useStyles2, type ComboboxOption } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { css } from '@emotion/css';
import {
  FIXED_REQUIREMENTS,
  PARAMETERIZED_REQUIREMENT_EXAMPLES,
  PARAMETERIZED_REQUIREMENT_PREFIXES,
  REQUIREMENT_DESCRIPTIONS,
  isValidConditionExpression,
  isValidRequirement,
} from '../../../types/requirements.types';
import { isAutoRecoverableRequirement } from '../../../recovery';
import { StorageKeys } from '../../../lib/storage-keys';
import { CLOUD_TOKEN_OBJECTIVE } from '../../../lib/workflow-objectives';
import { usePersistedBoolean } from '../../../hooks';
import { ChoiceConditionPicker } from './ChoiceConditionPicker';
import { useChoiceInputs } from './ChoiceInputsContext';
import { parseChoiceRequirement } from '../../../lib/choice-response';
import { HELPER_BY_PREFIX } from './condition-helpers';

const RAW_MODE_PREFERENCE_KEY = StorageKeys.BLOCK_EDITOR_CONDITION_RAW_MODE;

export type ConditionFieldMode = 'requirements' | 'objectives' | 'conditions' | 'verify';

export interface ConditionChipsFieldProps {
  /** Conditions use one expression per line so CSS commas stay literal. */
  value: string;
  onChange: (next: string) => void;
  /** What kind of field this is — used for placeholder text and labels. */
  mode: ConditionFieldMode;
  /** Optional `data-testid` prefix for the container. */
  testId?: string;
  /** When true, the "View raw" toggle is hidden (useful in narrow spaces). */
  hideRawToggle?: boolean;
}

interface PickerOption extends ComboboxOption<string> {
  /** Whether the option represents a parameterized prefix (needs an argument). */
  isPrefix: boolean;
}

const CHOICE_CONDITION_TYPE = 'checkbox-option-selected';
const CHOICE_PICKER_OPTION: PickerOption = {
  value: CHOICE_CONDITION_TYPE,
  label: 'Checkbox option selected',
  description: 'A reader selected an option in a checkbox group',
  isPrefix: true,
};

const PICKER_OPTIONS: PickerOption[] = [
  {
    value: CLOUD_TOKEN_OBJECTIVE,
    label: 'Cloud token created',
    description: 'The shared Cloud token form confirms successful creation in the current visible form',
    isPrefix: false,
  },
  ...FIXED_REQUIREMENTS.map((token): PickerOption => ({
    value: token,
    label: token,
    description: REQUIREMENT_DESCRIPTIONS[token] ?? '',
    isPrefix: false,
  })),
  ...PARAMETERIZED_REQUIREMENT_PREFIXES.filter((prefix) => prefix !== 'workflow-ready:').map(
    (prefix): PickerOption => ({
      value: prefix,
      label: prefix,
      description: REQUIREMENT_DESCRIPTIONS[prefix] ?? '',
      isPrefix: true,
    })
  ),
];

export function tokensFromString(value: string, mode: ConditionFieldMode): string[] {
  return value
    .split(mode === 'conditions' ? '\n' : ',')
    .map((t) => t.trim())
    .filter(Boolean);
}

function getPlaceholder(mode: ConditionFieldMode): string {
  switch (mode) {
    case 'requirements':
      return 'e.g., exists-reftarget, on-page:/dashboards';
    case 'objectives':
      return 'e.g., dashboard-exists, has-datasource:prometheus';
    case 'conditions':
      return 'One condition per line, e.g., !exists:.warning';
    case 'verify':
      return 'e.g., on-page:/dashboards';
  }
}

export function ConditionChipsField({
  value,
  onChange,
  mode,
  testId,
  hideRawToggle = false,
}: ConditionChipsFieldProps) {
  const styles = useStyles2(getStyles);
  const separator = mode === 'conditions' ? '\n' : ', ';
  const tokens = useMemo(() => tokensFromString(value, mode), [value, mode]);
  const choiceInputs = useChoiceInputs();
  const modeOptions = PICKER_OPTIONS.filter(
    (option) => mode !== 'requirements' || option.value !== CLOUD_TOKEN_OBJECTIVE
  );
  const pickerOptions =
    choiceInputs.length > 0 && (mode === 'requirements' || mode === 'conditions')
      ? [CHOICE_PICKER_OPTION, ...modeOptions]
      : modeOptions;
  const choiceLabel = (token: string) => {
    const condition = parseChoiceRequirement(token);
    const input = choiceInputs.find((item) => item.variableName === condition?.variableName);
    const option = input?.choices?.find((item) => item.id === condition?.optionId);
    return input && option ? `${input.prompt} includes ${option.text}` : token;
  };
  const [isRawMode, setIsRawMode] = usePersistedBoolean(RAW_MODE_PREFERENCE_KEY);
  const [isAdding, setIsAdding] = useState(false);
  const [pickedOption, setPickedOption] = useState<PickerOption | null>(null);
  const [argValue, setArgValue] = useState('');
  const [helperValid, setHelperValid] = useState(true);

  const toggleRawMode = useCallback(() => {
    setIsRawMode((prev) => !prev);
    setIsAdding(false);
  }, [setIsRawMode]);

  const removeChip = useCallback(
    (token: string) => {
      const next = tokens.filter((t) => t !== token);
      onChange(next.join(separator));
    },
    [tokens, onChange, separator]
  );

  const startAdd = useCallback(() => {
    setIsAdding(true);
    setPickedOption(null);
    setArgValue('');
    setHelperValid(true);
  }, []);

  const cancelAdd = useCallback(() => {
    setIsAdding(false);
    setPickedOption(null);
    setArgValue('');
    setHelperValid(true);
  }, []);

  const commitAdd = useCallback(() => {
    if (!pickedOption) {
      return;
    }
    if (pickedOption.isPrefix && (!argValue.trim() || !helperValid)) {
      return;
    }
    const newToken =
      pickedOption.value === CHOICE_CONDITION_TYPE
        ? `var-${argValue.trim()}`
        : pickedOption.isPrefix
          ? `${pickedOption.value}${argValue.trim()}`
          : pickedOption.value;
    if (!newToken || tokens.includes(newToken)) {
      cancelAdd();
      return;
    }
    onChange([...tokens, newToken].join(separator));
    cancelAdd();
  }, [pickedOption, argValue, helperValid, tokens, onChange, separator, cancelAdd]);

  const onArgKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitAdd();
      }
    },
    [commitAdd]
  );

  if (isRawMode) {
    return (
      <div data-testid={testId}>
        {mode === 'conditions' ? (
          <TextArea
            value={value}
            onChange={(e) => onChange(e.currentTarget.value)}
            placeholder={getPlaceholder(mode)}
          />
        ) : (
          <Input value={value} onChange={(e) => onChange(e.currentTarget.value)} placeholder={getPlaceholder(mode)} />
        )}
        {!hideRawToggle && (
          <div className={styles.rawToggleRow}>
            <Button size="sm" variant="secondary" fill="text" type="button" onClick={toggleRawMode} icon="apps">
              Use chip editor
            </Button>
          </div>
        )}
      </div>
    );
  }

  const argPlaceholder = (() => {
    if (!pickedOption?.isPrefix) {
      return '';
    }
    const example = PARAMETERIZED_REQUIREMENT_EXAMPLES.find((ex) => ex.prefix === pickedOption.value)?.example;
    if (example && example.startsWith(pickedOption.value)) {
      return example.slice(pickedOption.value.length);
    }
    return 'value';
  })();
  const HelperForPrefix =
    pickedOption?.value === CHOICE_CONDITION_TYPE
      ? ChoiceConditionPicker
      : pickedOption?.isPrefix
        ? HELPER_BY_PREFIX[pickedOption.value]
        : undefined;

  return (
    <div data-testid={testId}>
      <div className={styles.chipRow}>
        {tokens.length === 0 && <span className={styles.emptyHint}>{getPlaceholder(mode)}</span>}
        {tokens.map((token) => (
          <Chip mode={mode} key={token} token={token} label={choiceLabel(token)} onRemove={() => removeChip(token)} />
        ))}
        {!isAdding && (
          <Button size="sm" variant="secondary" fill="text" type="button" icon="plus" onClick={startAdd}>
            Add condition
          </Button>
        )}
        {!hideRawToggle && (
          <Button size="sm" variant="secondary" fill="text" type="button" onClick={toggleRawMode} icon="brackets-curly">
            View raw
          </Button>
        )}
      </div>

      {isAdding && (
        <div className={styles.addPanel} role="group" aria-label="Add condition">
          <Field label="Type" description="Pick a known requirement or parameterized prefix">
            <Combobox
              options={pickerOptions}
              value={pickedOption?.value ?? ''}
              onChange={(option) => {
                if (!option) {
                  setPickedOption(null);
                  return;
                }
                const matched = pickerOptions.find((o) => o.value === option.value) ?? null;
                setPickedOption(matched);
                setArgValue('');
                setHelperValid(matched?.value !== CHOICE_CONDITION_TYPE);
              }}
              placeholder="Pick a type…"
              data-testid={testId ? `${testId}-add-type` : undefined}
            />
          </Field>
          {pickedOption?.isPrefix && (
            <Field
              label="Value"
              description={REQUIREMENT_DESCRIPTIONS[pickedOption.value] ?? 'Value for the chosen prefix'}
            >
              {HelperForPrefix ? (
                <HelperForPrefix
                  value={argValue}
                  onChange={setArgValue}
                  onSubmit={commitAdd}
                  onValidityChange={setHelperValid}
                  testId={testId ? `${testId}-add-arg` : undefined}
                />
              ) : (
                <Input
                  value={argValue}
                  onChange={(e) => setArgValue(e.currentTarget.value)}
                  onKeyDown={onArgKeyDown}
                  placeholder={argPlaceholder}
                  autoFocus
                  data-testid={testId ? `${testId}-add-arg` : undefined}
                />
              )}
            </Field>
          )}
          <div className={styles.addActions}>
            <Button size="sm" variant="secondary" type="button" onClick={cancelAdd}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              type="button"
              onClick={commitAdd}
              disabled={
                !pickedOption || (pickedOption.isPrefix && (!argValue.trim() || (HelperForPrefix && !helperValid)))
              }
            >
              Add
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

interface ChipProps {
  mode: ConditionFieldMode;
  token: string;
  label: string;
  onRemove: () => void;
}

function Chip({ mode, token, label, onRemove }: ChipProps) {
  const styles = useStyles2(getStyles);
  const isRecoverable = isAutoRecoverableRequirement(token);
  const isKnown = mode === 'conditions' ? isValidConditionExpression(token) : isValidRequirement(token);
  const tooltipBody = !isKnown
    ? `Unknown condition — open "View raw" to edit, or remove this chip.`
    : isRecoverable
      ? 'Auto-recoverable: interactive learning can fix this at runtime if it fails'
      : (REQUIREMENT_DESCRIPTIONS[token] ?? REQUIREMENT_DESCRIPTIONS[token.split(':')[0] + ':'] ?? 'Custom condition');

  const chipClass = `${styles.chip} ${!isKnown ? styles.chipUnknown : isRecoverable ? styles.chipRecoverable : styles.chipKnown}`;

  return (
    <Tooltip content={tooltipBody} placement="top">
      <span className={chipClass}>
        {isRecoverable && <Icon name="check-circle" size="sm" className={styles.chipRecoverableIcon} aria-hidden />}
        {!isKnown && <Icon name="exclamation-triangle" size="sm" className={styles.chipUnknownIcon} aria-hidden />}
        <span className={styles.chipText}>{label}</span>
        <button type="button" aria-label={`Remove ${token}`} onClick={onRemove} className={styles.chipRemoveButton}>
          <Icon name="times" size="sm" />
        </button>
      </span>
    </Tooltip>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  chipRow: css({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.5),
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    backgroundColor: theme.colors.background.primary,
    minHeight: 36,
  }),
  emptyHint: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    padding: theme.spacing(0, 0.5),
  }),
  chip: css({
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.25, 0.5),
    borderRadius: theme.shape.radius.default,
    fontSize: theme.typography.bodySmall.fontSize,
    fontFamily: theme.typography.fontFamilyMonospace,
    border: `1px solid transparent`,
    lineHeight: 1.4,
  }),
  chipKnown: css({
    backgroundColor: theme.colors.background.secondary,
    color: theme.colors.text.primary,
    borderColor: theme.colors.border.weak,
  }),
  chipRecoverable: css({
    backgroundColor: theme.colors.success.transparent,
    color: theme.colors.text.primary,
    borderColor: theme.colors.success.border,
  }),
  chipUnknown: css({
    backgroundColor: theme.colors.warning.transparent,
    color: theme.colors.text.primary,
    borderColor: theme.colors.warning.border,
  }),
  chipRecoverableIcon: css({
    color: theme.colors.success.text,
    flexShrink: 0,
  }),
  chipUnknownIcon: css({
    color: theme.colors.warning.text,
    flexShrink: 0,
  }),
  chipText: css({
    whiteSpace: 'nowrap',
  }),
  chipRemoveButton: css({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    padding: 0,
    margin: 0,
    color: theme.colors.text.secondary,
    cursor: 'pointer',
    borderRadius: theme.shape.radius.default,
    '&:hover': {
      color: theme.colors.text.primary,
      backgroundColor: theme.colors.action.hover,
    },
  }),
  addPanel: css({
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(1),
    marginTop: theme.spacing(1),
    padding: theme.spacing(1),
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    backgroundColor: theme.colors.background.secondary,
  }),
  addActions: css({
    display: 'flex',
    gap: theme.spacing(1),
    justifyContent: 'flex-end',
  }),
  rawToggleRow: css({
    marginTop: theme.spacing(0.5),
  }),
});
