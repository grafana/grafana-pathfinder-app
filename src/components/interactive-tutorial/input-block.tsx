import { decodeChoiceSelection, encodeChoiceSelection } from '../../lib/choice-response';
import { normalizeHttpOrigin, normalizeHttpUrl, describeHttpInput } from '../../lib/input-value';
/**
 * Input Block Renderer
 *
 * Renders input blocks that collect user responses for use as variables.
 * Supports text input, boolean (checkbox), and datasource picker types.
 */

import type { ConditionInput } from '../../types/requirements.types';
import React, { useState, useCallback, useMemo, useEffect, useId, ReactNode } from 'react';
import { css } from '@emotion/css';
import { Button, Input, Checkbox, Field, useStyles2, Alert, Icon, Combobox, type ComboboxOption } from '@grafana/ui';
import { GrafanaTheme2 } from '@grafana/data';
import { useGuideResponsesOptional } from '../../docs-retrieval';
import { getStepBlockPositionProperties, reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { StorageEvents } from '../../lib/event-names';
import { logger } from '../../lib/logging';
import { testIds } from '../../constants/testIds';
import { DataCheckControls } from './data-check-controls';
import { useDatasourceOptions } from './use-datasource-options';
import { useDataCheck } from './use-data-check';
import { toAnalyticsValue } from '../../lib/analytics-values';
import { getTypographyVariant } from '../../styles/typography-compat';

/** Props for the InputBlock component */
export interface InputBlockProps {
  /** Authored block id, used to place the block in the guide's analytics position. */
  blockId?: string;
  /** The prompt text (markdown supported) */
  prompt: string;
  /** Input type: text, boolean, or datasource */
  inputType: 'text' | 'boolean' | 'datasource' | 'checkbox-group';
  choices?: Array<{ id: string; text: string }>;
  format?: 'http-origin' | 'http-url';
  /** Variable name for storing the response */
  variableName: string;
  /** Placeholder for text input */
  placeholder?: string;
  /** Label for checkbox input */
  checkboxLabel?: string;
  /** Default value */
  defaultValue?: string | boolean;
  /** Whether input is required */
  required?: boolean;
  /** Regex pattern for text validation */
  pattern?: string;
  /** Message shown when validation fails */
  validationMessage?: string;
  /** Requirements for this input */
  requirements?: ConditionInput;
  /** Whether input can be skipped */
  skippable?: boolean;
  /** Children elements (rendered prompt content) */
  children?: ReactNode;
  /** Filter datasources by type (e.g., 'prometheus', 'loki'). Only used when inputType is 'datasource'. */
  datasourceFilter?: string;
  /** Query whose non-empty result confirms the picked datasource holds the guide's data. Enables the check. */
  dataCheckQuery?: string;
  /** Message shown when the check finds no data */
  dataCheckFailureMessage?: string;
  /** Check query range start (defaults to now-1h) */
  dataCheckTimeFrom?: string;
  /** Check query range end (defaults to now) */
  dataCheckTimeTo?: string;
}

/** Get styles for the input block */
const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    marginBottom: theme.spacing(2),
    borderRadius: theme.shape.radius.lg,
    backgroundColor: theme.colors.background.primary,
    boxShadow: theme.shadows.z1,
  }),
  promptContainer: css({
    ...getTypographyVariant(theme, 'base'),
    fontWeight: theme.typography.fontWeightMedium,
    padding: theme.spacing(2),
    overflowWrap: 'anywhere',
    '&:empty': { display: 'none' },
    '& > :first-child': { marginTop: 0 },
    '& > :last-child': { marginBottom: 0 },
  }),
  panel: css({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: theme.spacing(2),
    padding: `calc(${theme.spacing(2)} - 1px)`,
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.lg,
    backgroundColor: theme.colors.background.secondary,
  }),
  buttonContainer: css({
    display: 'flex',
    flexWrap: 'wrap',
    gap: theme.spacing(1),
    alignItems: 'center',
    justifyContent: 'flex-end',
    '&:empty': { display: 'none' },
  }),
  savedIndicator: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
    color: theme.colors.success.text,
    fontSize: getTypographyVariant(theme, 'sm').fontSize,
  }),
  checkboxContainer: css({
    display: 'grid',
    gap: theme.spacing(1),
    '& label': { cursor: 'pointer' },
    '& > p': { margin: 0 },
  }),
  selectContainer: css({
    display: 'grid',
    gap: theme.spacing(1),
    '& > :empty': { display: 'none' },
  }),
});

export function InputBlock({
  inputType,
  choices,
  variableName,
  placeholder,
  checkboxLabel,
  defaultValue,
  required = false,
  pattern,
  format,
  validationMessage,
  skippable = false,
  children,
  datasourceFilter,
  dataCheckQuery,
  dataCheckFailureMessage,
  dataCheckTimeFrom,
  dataCheckTimeTo,
  blockId,
}: InputBlockProps) {
  const styles = useStyles2(getStyles);
  const responseContext = useGuideResponsesOptional();
  const promptId = useId();
  const optionIds = choices?.map((choice) => choice.id) ?? [];
  const selection = decodeChoiceSelection(responseContext?.getResponse(variableName), optionIds);
  useEffect(() => {
    if (inputType !== 'checkbox-group' || !responseContext || responseContext.isLoading) {
      return;
    }
    const stored = responseContext.getResponse(variableName);
    const ids = choices?.map((choice) => choice.id) ?? [];
    const normalized = encodeChoiceSelection(decodeChoiceSelection(stored, ids), ids);
    if (stored !== undefined && normalized !== stored) {
      if (normalized) {
        responseContext.setResponse(variableName, normalized);
      } else {
        responseContext.deleteResponse(variableName);
      }
    }
  }, [inputType, choices, responseContext, variableName]);

  const handleChoiceChange = (id: string, checked: boolean) => {
    const next = checked ? [...selection, id] : selection.filter((selected) => selected !== id);
    const encoded = encodeChoiceSelection(next, optionIds);
    if (encoded) {
      responseContext?.setResponse(variableName, encoded);
    } else {
      responseContext?.deleteResponse(variableName);
    }
    reportAppInteraction(UserInteraction.InputBlockSubmit, {
      input_type: 'checkbox_group',
      variable_name: variableName,
      is_update: responseContext?.hasResponse(variableName) ?? false,
    });
  };

  const {
    datasources,
    options: datasourceOptions,
    loading: datasourcesLoading,
  } = useDatasourceOptions(datasourceFilter, inputType === 'datasource');

  // Local state for the input value
  const [textValue, setTextValue] = useState<string>(() => {
    // Try to get existing response first
    const existing = responseContext?.getResponse(variableName);
    if (existing !== undefined && typeof existing === 'string') {
      return existing;
    }
    // Fall back to default value
    return typeof defaultValue === 'string' ? defaultValue : '';
  });

  const [boolValue, setBoolValue] = useState<boolean>(() => {
    // Try to get existing response first
    const existing = responseContext?.getResponse(variableName);
    if (existing !== undefined && typeof existing === 'boolean') {
      return existing;
    }
    // Fall back to default value
    return typeof defaultValue === 'boolean' ? defaultValue : false;
  });

  // State for datasource selection (stored as string name)
  const [datasourceValue, setDatasourceValue] = useState<string | null>(() => {
    const existing = responseContext?.getResponse(variableName);
    if (existing !== undefined && typeof existing === 'string') {
      return existing;
    }
    // Fall back to default value if it's a string
    return typeof defaultValue === 'string' ? defaultValue : null;
  });

  const [isSaved, setIsSaved] = useState(() => {
    return responseContext?.hasResponse(variableName) ?? false;
  });

  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedDatasource = datasourceValue ? (datasources.find((ds) => ds.name === datasourceValue) ?? null) : null;
  const dataCheck = useDataCheck({
    datasource: selectedDatasource,
    query: dataCheckQuery,
    timeFrom: dataCheckTimeFrom,
    timeTo: dataCheckTimeTo,
  });

  const patternRegex = useMemo(() => {
    if (!pattern) {
      return null;
    }
    try {
      return new RegExp(pattern);
    } catch {
      logger.warn(`[InputBlock] Invalid pattern regex: ${pattern}`);
      return null;
    }
  }, [pattern]);

  const validateTextInput = useCallback(
    (value: string): boolean => {
      if (required && !value.trim()) {
        setValidationError('This field is required');
        return false;
      }
      if (format && value && normalizeHttpUrl(value) === null) {
        setValidationError(
          'Enter a website address, such as example.com or https://example.com/shop, without embedded credentials'
        );
        return false;
      }
      if (patternRegex && value.trim() && !patternRegex.test(value)) {
        setValidationError(validationMessage || 'Invalid format');
        return false;
      }
      setValidationError(null);
      return true;
    },
    [required, patternRegex, validationMessage, format]
  );

  const validateDatasourceInput = useCallback(
    (value: string | null): boolean => {
      if (required && !value) {
        setValidationError('Please select a data source');
        return false;
      }
      setValidationError(null);
      return true;
    },
    [required]
  );

  // Handle text input change
  const handleTextChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setTextValue(e.target.value);
    setIsSaved(false);
    setValidationError(null);
  }, []);

  // Handle checkbox change - just update local state, save on button click
  const handleBoolChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.checked;
    setBoolValue(newValue);
    setIsSaved(false); // Mark as unsaved when changed
  }, []);

  // Handle datasource selection change
  const resetDataCheck = dataCheck.reset;
  const handleDatasourceChange = useCallback((option: ComboboxOption<string> | null) => {
    // The verdict clears itself: `useDataCheck` derives it against the current
    // pick, so every writer of this variable invalidates it, not just this one.
    setDatasourceValue(option?.value ?? null);
    setIsSaved(false);
    setValidationError(null);
  }, []);

  const runDataCheck = dataCheck.run;
  const dataCheckType = dataCheck.supportedType;
  const handleRunDataCheck = useCallback(async () => {
    reportAppInteraction(UserInteraction.DataCheckRun, {
      datasource_type: dataCheckType ?? 'unknown',
      variable_name: variableName,
      blocking: false,
      ...getStepBlockPositionProperties(blockId),
    });
    const { outcome, durationMs } = await runDataCheck();
    if (outcome === 'aborted') {
      return;
    }
    reportAppInteraction(outcome === 'passed' ? UserInteraction.DataCheckPassed : UserInteraction.DataCheckFailed, {
      datasource_type: dataCheckType ?? 'unknown',
      variable_name: variableName,
      blocking: false,
      outcome,
      duration_ms: durationMs,
      ...getStepBlockPositionProperties(blockId),
    });
  }, [runDataCheck, dataCheckType, variableName, blockId]);

  const handleReset = useCallback(() => {
    if (responseContext) {
      responseContext.deleteResponse(variableName);
    }
    // Reset to defaults
    if (inputType === 'text') {
      setTextValue(typeof defaultValue === 'string' ? defaultValue : '');
    } else if (inputType === 'boolean') {
      setBoolValue(typeof defaultValue === 'boolean' ? defaultValue : false);
    } else if (inputType === 'datasource') {
      setDatasourceValue(typeof defaultValue === 'string' ? defaultValue : null);
      resetDataCheck();
    }
    setIsSaved(false);
    setValidationError(null);
  }, [responseContext, variableName, inputType, defaultValue, resetDataCheck]);

  const handleSave = useCallback(() => {
    if (inputType === 'text') {
      if (!validateTextInput(textValue)) {
        return;
      }
      if (responseContext) {
        const wasAlreadySaved = isSaved;
        responseContext.setResponse(
          variableName,
          format === 'http-origin' && textValue
            ? normalizeHttpOrigin(textValue)!
            : format === 'http-url' && textValue
              ? normalizeHttpUrl(textValue)!
              : textValue.trim()
        );
        setIsSaved(true);

        reportAppInteraction(UserInteraction.InputBlockSubmit, {
          input_type: toAnalyticsValue(inputType),
          variable_name: variableName,
          is_update: wasAlreadySaved,
        });
      }
    } else if (inputType === 'boolean') {
      if (responseContext) {
        const wasAlreadySaved = isSaved;
        responseContext.setResponse(variableName, boolValue);
        setIsSaved(true);

        reportAppInteraction(UserInteraction.InputBlockSubmit, {
          input_type: toAnalyticsValue(inputType),
          variable_name: variableName,
          is_update: wasAlreadySaved,
        });
      }
    } else if (inputType === 'datasource') {
      if (!validateDatasourceInput(datasourceValue)) {
        return;
      }
      if (responseContext) {
        const wasAlreadySaved = isSaved;
        responseContext.setResponse(variableName, datasourceValue ?? '');
        setIsSaved(true);

        reportAppInteraction(UserInteraction.InputBlockSubmit, {
          input_type: toAnalyticsValue(inputType),
          variable_name: variableName,
          is_update: wasAlreadySaved,
        });
      }
    }
  }, [
    inputType,
    textValue,
    boolValue,
    datasourceValue,
    validateTextInput,
    format,
    validateDatasourceInput,
    responseContext,
    variableName,
    isSaved,
  ]);

  const handleSkip = useCallback(() => {
    setIsSaved(true);
  }, []);

  // Also handles initial sync when context finishes loading via a custom event
  useEffect(() => {
    // Handler for response changes (including initial load completion)
    const handleResponseChange = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      // Only react to changes for this variable, wildcard (clear all), or initial load
      const isRelevant =
        detail.variableName === variableName || detail.variableName === '*' || detail.type === 'initial-load';

      if (!isRelevant) {
        return;
      }

      const savedValue = responseContext?.getResponse(variableName);
      if (savedValue === undefined) {
        // Response was cleared or doesn't exist - reset to defaults
        if (inputType === 'text') {
          setTextValue(typeof defaultValue === 'string' ? defaultValue : '');
        } else if (inputType === 'boolean') {
          setBoolValue(typeof defaultValue === 'boolean' ? defaultValue : false);
        } else if (inputType === 'datasource') {
          setDatasourceValue(typeof defaultValue === 'string' ? defaultValue : null);
        }
        setIsSaved(false);
      } else if ((inputType === 'text' || inputType === 'datasource') && typeof savedValue === 'string') {
        if (inputType === 'text') {
          setTextValue(savedValue);
        } else {
          setDatasourceValue(savedValue);
        }
        setIsSaved(true);
      } else if (inputType === 'boolean' && typeof savedValue === 'boolean') {
        setBoolValue(savedValue);
        setIsSaved(true);
      }
    };

    window.addEventListener(StorageEvents.GuideResponseChanged, handleResponseChange);

    // If context is already loaded, trigger a sync now
    // This handles the case where the input mounts after context has finished loading
    if (responseContext && !responseContext.isLoading) {
      const savedValue = responseContext.getResponse(variableName);
      if (savedValue !== undefined) {
        // Dispatch a synthetic event to trigger the handler
        window.dispatchEvent(
          new CustomEvent(StorageEvents.GuideResponseChanged, {
            detail: { type: 'initial-load', variableName, value: savedValue },
          })
        );
      }
    }

    return () => window.removeEventListener(StorageEvents.GuideResponseChanged, handleResponseChange);
  }, [responseContext, responseContext?.isLoading, variableName, inputType, defaultValue]);

  // If no context provider, show error
  if (!responseContext) {
    return (
      <Alert title="Configuration error" severity="warning">
        Input blocks require a GuideResponseProvider. This input will not be able to store responses.
      </Alert>
    );
  }

  // Render the appropriate input based on type
  const renderInput = () => {
    switch (inputType) {
      case 'text': {
        const description = describeHttpInput(textValue, format);
        return (
          <Field
            label={description ? '' : undefined}
            invalid={!!validationError}
            error={validationError}
            description={description}
            noMargin
          >
            <Input
              aria-labelledby={promptId}
              value={textValue}
              onChange={handleTextChange}
              placeholder={placeholder}
              data-testid={testIds.interactive.inputField(variableName)}
            />
          </Field>
        );
      }

      case 'checkbox-group':
        return (
          <div
            role="group"
            aria-labelledby={promptId}
            className={styles.checkboxContainer}
            data-choice-question={variableName}
          >
            {choices?.map((choice) => (
              <Checkbox
                key={choice.id}
                label={choice.text}
                checked={selection.includes(choice.id)}
                disabled={responseContext.isLoading}
                onChange={(event) => handleChoiceChange(choice.id, event.currentTarget.checked)}
              />
            ))}
            {required && selection.length === 0 && <p role="status">Select at least one option to continue</p>}
          </div>
        );

      case 'boolean':
        return (
          <div className={styles.checkboxContainer}>
            <Checkbox label={checkboxLabel || 'Yes'} checked={boolValue} onChange={handleBoolChange} />
          </div>
        );

      case 'datasource':
        if (!datasourcesLoading && datasourceOptions.length === 0) {
          const filterMsg = datasourceFilter ? ` of type "${datasourceFilter}"` : '';
          return (
            <Alert title="No data sources available" severity="warning" bottomSpacing={0}>
              No data sources{filterMsg} are configured in this Grafana instance.
            </Alert>
          );
        }
        return (
          <div className={styles.selectContainer}>
            <Field invalid={!!validationError} error={validationError} noMargin>
              <Combobox
                aria-labelledby={promptId}
                options={datasourceOptions}
                value={datasourceValue}
                loading={datasourcesLoading}
                disabled={datasourcesLoading}
                onChange={handleDatasourceChange}
                placeholder={placeholder || 'Select a data source...'}
                isClearable
                data-testid={testIds.interactive.datasourcePicker(variableName)}
              />
            </Field>
            {dataCheckQuery && (
              <DataCheckControls
                state={dataCheck.state}
                failureDetail={dataCheck.failureDetail}
                failureMessage={dataCheckFailureMessage}
                canRun={dataCheck.canRun}
                isUnsupportedType={Boolean(selectedDatasource) && !dataCheck.supportedType}
                onRun={handleRunDataCheck}
                runButtonSize="md"
                runTestId={testIds.advisoryDataCheck.runQueryButton(variableName)}
                failureTestId={testIds.advisoryDataCheck.failure(variableName)}
              />
            )}
            {dataCheckQuery && dataCheck.state === 'passed' && (
              <span className={styles.savedIndicator}>
                <Icon name="check" />
                Data available
              </span>
            )}
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div
      className={styles.container}
      data-guide-component=""
      data-required-choice-unanswered={
        inputType === 'checkbox-group' && required && selection.length === 0 ? 'true' : undefined
      }
    >
      <div className={styles.promptContainer} id={promptId}>
        {children}
      </div>

      <div className={styles.panel}>
        {renderInput()}
        <div className={styles.buttonContainer}>
          {inputType !== 'checkbox-group' && skippable && !required && !isSaved && (
            <Button
              variant="secondary"
              size="md"
              onClick={handleSkip}
              data-testid={testIds.interactive.inputSkipButton(variableName)}
            >
              Skip
            </Button>
          )}

          {(inputType === 'checkbox-group' ? selection.length > 0 : isSaved) && (
            <span className={styles.savedIndicator}>
              <Icon name="check" />
              Saved
            </span>
          )}

          {(inputType === 'checkbox-group' ? selection.length > 0 : isSaved) && (
            <Button
              variant="secondary"
              size="md"
              onClick={handleReset}
              data-testid={testIds.interactive.inputResetButton(variableName)}
            >
              Reset
            </Button>
          )}

          {inputType !== 'checkbox-group' && (
            <Button
              variant="primary"
              size="md"
              onClick={handleSave}
              data-testid={testIds.interactive.inputSaveButton(variableName)}
            >
              {isSaved ? 'Update' : 'Save'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

// Add display name for debugging
InputBlock.displayName = 'InputBlock';
