import React, { useState, useCallback } from 'react';
import { Button, Field, Input, TextArea, RadioButtonGroup, Checkbox, Badge, useStyles2, Alert } from '@grafana/ui';
import { getBlockFormStyles } from '../block-editor.styles';
import { COMMON_REQUIREMENTS } from '../../../constants/interactive-config';
import { TypeSwitchDropdown } from './TypeSwitchDropdown';
import { testIds } from '../../../constants/testIds';
import { slugify } from '../../../utils/slug';
import { createInstanceId } from '../../../lib/create-instance-id';
import type { BlockFormProps, JsonBlock } from '../types';
import type { JsonInputBlock } from '../../../types/json-guide.types';
import { carryOverUnownedFields } from './carry-over-fields';

function isInputBlock(block: JsonBlock): block is JsonInputBlock {
  return block.type === 'input';
}

const INPUT_TYPE_OPTIONS = [
  { label: 'Text', value: 'text' as const },
  { label: 'Checkbox', value: 'boolean' as const },
  { label: 'Checkbox group', value: 'checkbox-group' as const },
  { label: 'Datasource', value: 'datasource' as const },
];

function isValidVariableName(name: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);
}

function isValidRegexPattern(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

const INPUT_OWNED_FIELDS = [
  'type',
  'id',
  'prompt',
  'inputType',
  'choices',
  'variableName',
  'placeholder',
  'checkboxLabel',
  'defaultValue',
  'required',
  'pattern',
  'validationMessage',
  'requirements',
  'skippable',
  'datasourceFilter',
  'dataCheckQuery',
  'dataCheckFailureMessage',
  'dataCheckTimeFrom',
  'dataCheckTimeTo',
  'dataCheckBlocking',
] as const satisfies ReadonlyArray<keyof JsonInputBlock>;

export function InputBlockForm({
  initialData,
  onSubmit,
  onCancel,
  isEditing = false,
  onSwitchBlockType,
}: BlockFormProps) {
  const styles = useStyles2(getBlockFormStyles);

  const initial = initialData && isInputBlock(initialData) ? initialData : null;

  // Blur-gate inline errors (regex is often temporarily invalid while typing); seed when editing bad data.
  const [patternBlurred, setPatternBlurred] = useState(() => {
    const initialPattern = initial?.pattern?.trim() ?? '';
    return initialPattern.length > 0 && !isValidRegexPattern(initialPattern);
  });

  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  const [inputType, setInputType] = useState<JsonInputBlock['inputType']>(initial?.inputType ?? 'text');
  const [variableName, setVariableName] = useState(initial?.variableName ?? '');
  const [placeholder, setPlaceholder] = useState(initial?.placeholder ?? '');
  const [checkboxLabel, setCheckboxLabel] = useState(initial?.checkboxLabel ?? '');
  const [choices, setChoices] = useState(() => initial?.choices ?? [{ id: createInstanceId(), text: '' }]);
  const [defaultValue, setDefaultValue] = useState<string | boolean>(initial?.defaultValue ?? '');
  const [required, setRequired] = useState(initial?.required ?? false);
  const [pattern, setPattern] = useState(initial?.pattern ?? '');
  const [validationMessage, setValidationMessage] = useState(initial?.validationMessage ?? '');
  const [requirements, setRequirements] = useState(initial?.requirements?.join(', ') ?? '');
  const [skippable, setSkippable] = useState(initial?.skippable ?? false);
  const [datasourceFilter, setDatasourceFilter] = useState(initial?.datasourceFilter ?? '');
  const [dataCheckQuery, setDataCheckQuery] = useState(initial?.dataCheckQuery ?? '');
  const [dataCheckFailureMessage, setDataCheckFailureMessage] = useState(initial?.dataCheckFailureMessage ?? '');
  const [dataCheckTimeFrom, setDataCheckTimeFrom] = useState(initial?.dataCheckTimeFrom ?? '');
  const [dataCheckTimeTo, setDataCheckTimeTo] = useState(initial?.dataCheckTimeTo ?? '');
  const [dataCheckBlocking, setDataCheckBlocking] = useState(initial?.dataCheckBlocking ?? false);

  const handleRequirementClick = useCallback((req: string) => {
    setRequirements((prev) => {
      if (prev.includes(req)) {
        return prev;
      }
      return prev ? `${prev}, ${req}` : req;
    });
  }, []);

  const handleSubmit = useCallback(
    (e: React.SubmitEvent) => {
      e.preventDefault();

      if (inputType === 'text' && pattern.trim().length > 0 && !isValidRegexPattern(pattern.trim())) {
        setPatternBlurred(true);
        return;
      }

      const hasDataCheck = inputType === 'datasource' && dataCheckQuery.trim().length > 0;

      const reqArray = requirements
        .split(',')
        .map((r) => r.trim())
        .filter((r) => r.length > 0);

      const isBlockingCheck = hasDataCheck && dataCheckBlocking;
      // The form has no id field, so an edit would otherwise drop the one the
      // guide already carries — and a blocking check is schema-invalid without
      // one, because its completion records are keyed on it. Derived from
      // `variableName`, which is already a validated identifier, so the id is
      // written into the JSON and survives later edits.
      const blockId = initial?.id ?? (isBlockingCheck ? `check-${slugify(variableName.trim())}` : undefined);

      const { format, ...carried } = carryOverUnownedFields(initial, INPUT_OWNED_FIELDS);

      const block: JsonInputBlock = {
        ...carried,
        ...(inputType === 'text' && format && { format }),
        type: 'input',
        ...(blockId && { id: blockId }),
        prompt: prompt.trim(),
        inputType,
        variableName: variableName.trim(),
        ...(inputType === 'text' && placeholder.trim() && { placeholder: placeholder.trim() }),
        ...(inputType === 'datasource' && placeholder.trim() && { placeholder: placeholder.trim() }),
        ...(inputType === 'boolean' && checkboxLabel.trim() && { checkboxLabel: checkboxLabel.trim() }),
        ...(inputType === 'checkbox-group' && {
          choices: choices.map((choice) => ({ ...choice, text: choice.text.trim() })),
        }),
        ...(inputType === 'text' &&
          typeof defaultValue === 'string' &&
          defaultValue.trim() && { defaultValue: defaultValue.trim() }),
        ...(inputType === 'boolean' && typeof defaultValue === 'boolean' && { defaultValue }),
        ...(required && { required }),
        ...(inputType === 'text' && pattern.trim() && { pattern: pattern.trim() }),
        ...(validationMessage.trim() && { validationMessage: validationMessage.trim() }),
        ...(reqArray.length > 0 && { requirements: reqArray }),
        ...(skippable && { skippable }),
        ...(inputType === 'datasource' && datasourceFilter.trim() && { datasourceFilter: datasourceFilter.trim() }),
        // The query is what enables the check, so the rest is dropped without it —
        // the schema rejects a check field that could never take effect.
        ...(hasDataCheck && {
          dataCheckQuery: dataCheckQuery.trim(),
          ...(dataCheckFailureMessage.trim() && { dataCheckFailureMessage: dataCheckFailureMessage.trim() }),
          ...(dataCheckTimeFrom.trim() && { dataCheckTimeFrom: dataCheckTimeFrom.trim() }),
          ...(dataCheckTimeTo.trim() && { dataCheckTimeTo: dataCheckTimeTo.trim() }),
          ...(dataCheckBlocking && { dataCheckBlocking }),
        }),
      };

      onSubmit(block);
    },
    [
      prompt,
      inputType,
      variableName,
      placeholder,
      checkboxLabel,
      choices,
      defaultValue,
      required,
      pattern,
      validationMessage,
      requirements,
      skippable,
      datasourceFilter,
      dataCheckQuery,
      dataCheckFailureMessage,
      dataCheckTimeFrom,
      dataCheckTimeTo,
      dataCheckBlocking,
      initial,
      onSubmit,
    ]
  );

  const hasPrompt = prompt.trim().length > 0;
  const hasValidVariableName = variableName.trim().length > 0 && isValidVariableName(variableName.trim());
  const hasValidRegexPattern =
    inputType !== 'text' || pattern.trim().length === 0 || isValidRegexPattern(pattern.trim());
  const hasValidChoices =
    inputType !== 'checkbox-group' || (choices.length > 0 && choices.every((choice) => choice.text.trim().length > 0));
  const isValid = hasPrompt && hasValidVariableName && hasValidRegexPattern && hasValidChoices;

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      <Alert title="Input block" severity="info">
        Collect user responses that can be used as variables elsewhere in the guide. Use{' '}
        <code>{'{{variableName}}'}</code> in content, selectors, or <code>var-variableName:value</code> in requirements.
      </Alert>

      {/* Prompt */}
      <Field label="Prompt" description="The question or instruction shown to the user (supports markdown)" required>
        <TextArea
          value={prompt}
          onChange={(e) => setPrompt(e.currentTarget.value)}
          rows={2}
          placeholder={
            inputType === 'datasource'
              ? 'e.g., Select the data source you want to use for this guide:'
              : 'e.g., What is the name of your Prometheus data source?'
          }
        />
      </Field>

      {/* Input Type */}
      <Field
        label="Input type"
        description="Text for free-form input, checkbox for yes/no, datasource for selecting from available data sources"
      >
        <RadioButtonGroup
          options={INPUT_TYPE_OPTIONS}
          value={inputType}
          onChange={(value) => {
            setInputType(value);
            if (value === 'checkbox-group' && !variableName.trim()) {
              setVariableName(`choices_${createInstanceId().replace(/-/g, '_')}`);
            }
          }}
        />
      </Field>

      {/* Variable Name */}
      <Field
        label="Variable name"
        description="Identifier for referencing this response (letters, numbers, underscores)"
        required
        invalid={variableName.length > 0 && !isValidVariableName(variableName)}
        error={
          variableName.length > 0 && !isValidVariableName(variableName)
            ? 'Must start with letter/underscore, contain only letters, numbers, underscores'
            : undefined
        }
      >
        <Input
          value={variableName}
          onChange={(e) => setVariableName(e.currentTarget.value)}
          placeholder={inputType === 'datasource' ? 'e.g., selectedDatasource' : 'e.g., prometheusDataSource'}
        />
      </Field>

      {/* Text-specific fields */}
      {inputType === 'text' && (
        <>
          <Field label="Placeholder" description="Hint text shown in the empty input field">
            <Input
              value={placeholder}
              onChange={(e) => setPlaceholder(e.currentTarget.value)}
              placeholder="e.g., Enter data source name..."
            />
          </Field>

          <Field label="Default value" description="Pre-filled value (user can change it)">
            <Input
              value={typeof defaultValue === 'string' ? defaultValue : ''}
              onChange={(e) => setDefaultValue(e.currentTarget.value)}
              placeholder="e.g., prometheus"
            />
          </Field>

          <Field
            label="Validation pattern"
            description="Regex pattern for validating input (optional)"
            invalid={patternBlurred && !hasValidRegexPattern}
            error={patternBlurred && !hasValidRegexPattern ? 'Invalid regex pattern' : undefined}
          >
            <Input
              value={pattern}
              onChange={(e) => setPattern(e.currentTarget.value)}
              onBlur={() => setPatternBlurred(true)}
              placeholder="e.g., ^[a-z][a-z0-9-]*$"
            />
          </Field>

          {pattern && (
            <Field label="Validation message" description="Message shown when validation fails">
              <Input
                value={validationMessage}
                onChange={(e) => setValidationMessage(e.currentTarget.value)}
                placeholder="e.g., Name must be lowercase with hyphens only"
              />
            </Field>
          )}
        </>
      )}

      {/* Boolean-specific fields */}
      {inputType === 'checkbox-group' && (
        <Field
          label="Options"
          description="Readers can select any combination. Option IDs remain stable when you change a label."
        >
          <div>
            {choices.map((choice, index) => (
              <div key={choice.id}>
                <Input
                  aria-label={`Option ${index + 1}`}
                  value={choice.text}
                  onChange={(event) => {
                    const text = event.currentTarget.value;
                    setChoices((previous) =>
                      previous.map((item) => (item.id === choice.id ? { ...item, text } : item))
                    );
                  }}
                />
                <Button
                  type="button"
                  variant="secondary"
                  aria-label={`Remove option ${index + 1}`}
                  onClick={() => setChoices((previous) => previous.filter((item) => item.id !== choice.id))}
                >
                  Remove
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="secondary"
              disabled={choices.length >= 20}
              onClick={() => setChoices((previous) => [...previous, { id: createInstanceId(), text: '' }])}
            >
              Add option
            </Button>
          </div>
        </Field>
      )}

      {inputType === 'boolean' && (
        <>
          <Field label="Checkbox label" description="Text shown next to the checkbox">
            <Input
              value={checkboxLabel}
              onChange={(e) => setCheckboxLabel(e.currentTarget.value)}
              placeholder="e.g., I accept the data usage policy"
            />
          </Field>

          <Field label="Default checked">
            <Checkbox
              className={styles.checkbox}
              label="Checkbox is checked by default"
              checked={defaultValue === true}
              onChange={(e) => setDefaultValue(e.currentTarget.checked)}
            />
          </Field>
        </>
      )}

      {/* Datasource-specific fields */}
      {inputType === 'datasource' && (
        <>
          <Field label="Placeholder" description="Hint text shown in the dropdown">
            <Input
              value={placeholder}
              onChange={(e) => setPlaceholder(e.currentTarget.value)}
              placeholder="e.g., Select a data source..."
            />
          </Field>

          <Field
            label="Datasource filter"
            description="Filter data sources by plugin type (e.g., prometheus, loki, testdata). Partial matches supported. Leave empty to show all."
          >
            <Input
              value={datasourceFilter}
              onChange={(e) => setDatasourceFilter(e.currentTarget.value)}
              placeholder="e.g., prometheus, testdata"
            />
          </Field>

          <Field
            label="Data check query"
            description="Optional. Runs against the data source the user picks and passes when it returns data, so the guide can confirm the data it teaches against is really there. Prometheus, Loki, Tempo, and Pyroscope only."
          >
            <Input
              value={dataCheckQuery}
              onChange={(e) => setDataCheckQuery(e.currentTarget.value)}
              placeholder="e.g., container_cpu_usage_seconds_total"
            />
          </Field>

          {dataCheckQuery.trim().length > 0 && (
            <>
              <Field label="Check failure message" description="Shown when the check finds no data">
                <Input
                  value={dataCheckFailureMessage}
                  onChange={(e) => setDataCheckFailureMessage(e.currentTarget.value)}
                  placeholder="e.g., No container metrics here. Pick a data source scraping cAdvisor."
                />
              </Field>

              <Field label="Check range from" description="Defaults to now-1h">
                <Input
                  value={dataCheckTimeFrom}
                  onChange={(e) => setDataCheckTimeFrom(e.currentTarget.value)}
                  placeholder="e.g., now-6h"
                />
              </Field>

              <Field label="Check range to" description="Defaults to now">
                <Input
                  value={dataCheckTimeTo}
                  onChange={(e) => setDataCheckTimeTo(e.currentTarget.value)}
                  placeholder="e.g., now"
                />
              </Field>

              <Field label="Blocking">
                <Checkbox
                  className={styles.checkbox}
                  label="A failing check holds the section up until it passes or is skipped"
                  checked={dataCheckBlocking}
                  onChange={(e) => setDataCheckBlocking(e.currentTarget.checked)}
                />
              </Field>
            </>
          )}
        </>
      )}

      {/* Required */}
      <div className={styles.section}>
        <div className={styles.sectionTitle}>Options</div>
        <Checkbox
          className={styles.checkbox}
          label="Required (user must provide a value to proceed)"
          checked={required}
          onChange={(e) => setRequired(e.currentTarget.checked)}
        />
        <Checkbox
          className={styles.checkbox}
          label="Skippable (user can skip this input)"
          checked={skippable}
          onChange={(e) => setSkippable(e.currentTarget.checked)}
        />
      </div>

      {/* Requirements */}
      <Field label="Requirements" description="Conditions that must be met before showing this input (comma-separated)">
        <Input
          value={requirements}
          onChange={(e) => setRequirements(e.currentTarget.value)}
          placeholder="e.g., on-page:/connections/datasources"
        />
      </Field>
      <div className={styles.requirementsContainer}>
        <span className={styles.requirementsLabel}>Quick add:</span>
        <div className={styles.requirementsChips}>
          {COMMON_REQUIREMENTS.slice(0, 6).map((req) => (
            <Badge
              key={req}
              text={req}
              color="blue"
              className={styles.requirementChip}
              onClick={() => handleRequirementClick(req)}
            />
          ))}
        </div>
      </div>

      {/* Usage preview */}
      {variableName.trim() && (
        <div className={styles.section}>
          <div className={styles.sectionTitle}>Usage examples</div>
          <div className={styles.codePreview}>
            <div>
              In content: <code>{`{{${variableName.trim()}}}`}</code>
            </div>
            <div>
              In selector: <code>{`button:contains({{${variableName.trim()}}})`}</code>
            </div>
            <div>
              As requirement: <code>{`var-${variableName.trim()}:*`}</code> (any value)
            </div>
            {inputType === 'boolean' && (
              <div>
                Boolean check: <code>{`var-${variableName.trim()}:true`}</code>
              </div>
            )}
          </div>
        </div>
      )}

      <div className={styles.footer}>
        {isEditing && onSwitchBlockType && (
          <div className={styles.footerLeft}>
            <TypeSwitchDropdown currentType="input" onSwitch={onSwitchBlockType} blockData={initialData} />
          </div>
        )}
        <Button variant="secondary" onClick={onCancel} type="button" data-testid={testIds.blockEditor.formCancelButton}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={!isValid} data-testid={testIds.blockEditor.submitButton}>
          {isEditing ? 'Update block' : 'Add block'}
        </Button>
      </div>
    </form>
  );
}

InputBlockForm.displayName = 'InputBlockForm';
