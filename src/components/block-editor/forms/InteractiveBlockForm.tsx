/**
 * Interactive Block Form
 *
 * Form for creating/editing interactive blocks with DOM picker integration.
 */

import React, { useState, useCallback } from 'react';
import {
  Button,
  Field,
  Input,
  TextArea,
  Combobox,
  Checkbox,
  useStyles2,
  Stack,
  Switch,
  type ComboboxOption,
} from '@grafana/ui';
import { getBlockFormStyles } from '../block-editor.styles';
import { INTERACTIVE_ACTIONS, POPOUT_TARGET_MODES, TARGET_STATE_OPTIONS, parseAuthoredTargetState } from '../constants';
import { TypeSwitchDropdown } from './TypeSwitchDropdown';
import { suggestDefaultRequirements, mergeRequirements } from './requirements-suggester';
import { ConditionChipsField } from './ConditionChipsField';
import { SuggestedRequirementsRow } from './SuggestedRequirementsRow';
import {
  useFieldLint,
  ConditionLintMessages,
  replaceTokenInConditionField,
  removeTokenFromConditionField,
} from '../lint';
import { testIds } from '../../../constants/testIds';
import { generateFallbackSelectors, querySelectorAllEnhanced, resolveSelector } from '../../../lib/dom';
import { SelectorHealthBadge } from '../SelectorHealthBadge';
import { SelectorTestOverlay } from '../SelectorTestOverlay';
import { useSelectorTest } from '../useSelectorTest';
import type { BlockFormProps, JsonBlock, JsonInteractiveAction } from '../types';
import type { JsonInteractiveBlock } from '../../../types/json-guide.types';
import { carryOverUnownedFields } from './carry-over-fields';

/** Assistant content type options */
const ASSISTANT_TYPE_OPTIONS: Array<ComboboxOption<'query' | 'config' | 'code' | 'text'>> = [
  { value: 'query', label: 'Query', description: 'PromQL, LogQL, or other query languages' },
  { value: 'config', label: 'Configuration', description: 'Configuration values or settings' },
  { value: 'code', label: 'Code', description: 'Code snippets' },
  { value: 'text', label: 'Text', description: 'General text content' },
];

/**
 * Type guard for interactive blocks
 */
function isInteractiveBlock(block: JsonBlock): block is JsonInteractiveBlock {
  return block.type === 'interactive';
}

const ACTION_OPTIONS: Array<ComboboxOption<JsonInteractiveAction>> = INTERACTIVE_ACTIONS.map((a) => ({
  value: a.value as JsonInteractiveAction,
  label: a.label,
  description: a.description,
}));

type PopoutTargetMode = (typeof POPOUT_TARGET_MODES)[number]['value'];
const POPOUT_TARGET_OPTIONS: Array<ComboboxOption<PopoutTargetMode>> = POPOUT_TARGET_MODES.map((m) => ({
  value: m.value,
  label: m.label,
}));
const DEFAULT_POPOUT_TARGET: PopoutTargetMode = 'floating';

function isPopoutTargetMode(value: string): value is PopoutTargetMode {
  return value === 'sidebar' || value === 'floating';
}

const INTERACTIVE_OWNED_FIELDS = [
  'type',
  'action',
  'targetAction',
  'reftarget',
  'refTarget',
  'targetvalue',
  'targetValue',
  'targetstate',
  'targetState',
  'content',
  'tooltip',
  'requirements',
  'objectives',
  'skippable',
  'hint',
  'formHint',
  'showMe',
  'doIt',
  'completeEarly',
  'verify',
  'lazyRender',
  'scrollContainer',
  'openGuide',
  'assistantEnabled',
  'assistantId',
  'assistantType',
] as const satisfies ReadonlyArray<keyof JsonInteractiveBlock>;

/**
 * Interactive block form component
 */
export function InteractiveBlockForm({
  initialData,
  onSubmit,
  onCancel,
  isEditing = false,
  onPickerModeChange,
  onSwitchBlockType,
}: BlockFormProps) {
  const styles = useStyles2(getBlockFormStyles);

  // Initialize from existing data or defaults
  const initial = initialData && isInteractiveBlock(initialData) ? initialData : null;
  const [action, setAction] = useState<JsonInteractiveAction>(initial?.action ?? 'highlight');
  const [reftarget, setReftarget] = useState(initial?.reftarget ?? '');
  const [targetvalue, setTargetvalue] = useState(initial?.targetvalue ?? '');
  const [targetstate, setTargetstate] = useState(initial?.targetstate === undefined ? '' : String(initial.targetstate));
  const [content, setContent] = useState(initial?.content ?? '');
  const [tooltip, setTooltip] = useState(initial?.tooltip ?? '');
  const [requirements, setRequirements] = useState(initial?.requirements?.join(', ') ?? '');
  const [objectives, setObjectives] = useState(initial?.objectives?.join(', ') ?? '');
  const [skippable, setSkippable] = useState(initial?.skippable ?? false);
  const [hint, setHint] = useState(initial?.hint ?? '');
  const [formHint, setFormHint] = useState(initial?.formHint ?? '');
  const [showMe, setShowMe] = useState(initial?.showMe ?? true);
  const [doIt, setDoIt] = useState(initial?.doIt ?? true);
  const [completeEarly, setCompleteEarly] = useState(initial?.completeEarly ?? false);
  const [verify, setVerify] = useState(initial?.verify ?? '');
  const [lazyRender, setLazyRender] = useState(initial?.lazyRender ?? false);
  const [scrollContainer, setScrollContainer] = useState(initial?.scrollContainer ?? '');
  const [openGuide, setOpenGuide] = useState(initial?.openGuide ?? '');

  // On-demand alternative selectors (computed via "Show alternatives" button)
  const [alternatives, setAlternatives] = useState<string[]>([]);
  const [showAlternatives, setShowAlternatives] = useState(false);

  // Selector test hook
  const { testSelector, testResult, clearTest } = useSelectorTest();

  // AI customization state
  const [assistantEnabled, setAssistantEnabled] = useState(initial?.assistantEnabled ?? false);
  const [assistantId, setAssistantId] = useState(initial?.assistantId ?? '');
  const [assistantType, setAssistantType] = useState<'query' | 'config' | 'code' | 'text'>(
    initial?.assistantType ?? 'query'
  );

  // Start element picker - pass callback to receive selected element
  const startPicker = useCallback(() => {
    onPickerModeChange?.(true, (selector: string) => {
      setReftarget(selector);
      // Auto-add default requirements based on selector pattern
      const suggestions = suggestDefaultRequirements(action, selector);
      if (suggestions.length > 0) {
        setRequirements((prev) => mergeRequirements(prev, suggestions));
      }
    });
  }, [onPickerModeChange, action]);

  const handleSubmit = useCallback(
    (e: React.SubmitEvent) => {
      e.preventDefault();

      // Parse requirements and objectives from comma-separated strings
      const reqArray = requirements
        .split(',')
        .map((r) => r.trim())
        .filter((r) => {
          return r.length > 0;
        });
      const objArray = objectives
        .split(',')
        .map((o) => o.trim())
        .filter((o) => {
          return o.length > 0;
        });

      // noop and popout actions don't operate on a DOM element and skip most fields
      const isNoopAction = action === 'noop';
      const isPopoutAction = action === 'popout';
      // Treat both actions like noop for the bulk of the optional-field gating below.
      const isStateOnlyAction = isNoopAction || isPopoutAction;
      const authoredTargetState = parseAuthoredTargetState(targetstate);

      const { validateInput, ...carried } = carryOverUnownedFields(initial, INTERACTIVE_OWNED_FIELDS);

      const block: JsonInteractiveBlock = {
        ...carried,
        ...(validateInput !== undefined && action === 'formfill' && targetvalue.trim() && { validateInput }),
        type: 'interactive',
        action,
        // Only include reftarget for actions that operate on DOM elements
        ...(!isStateOnlyAction && reftarget.trim() && { reftarget: reftarget.trim() }),
        content: content.trim(),
        // formfill stores the value to fill; popout stores the target panel mode.
        ...(!isStateOnlyAction && targetvalue.trim() && { targetvalue: targetvalue.trim() }),
        ...(isPopoutAction &&
          isPopoutTargetMode(targetvalue.trim()) && { targetvalue: targetvalue.trim() as PopoutTargetMode }),
        ...((action === 'highlight' || action === 'button') &&
          authoredTargetState !== undefined && { targetstate: authoredTargetState }),
        ...(!isNoopAction && tooltip.trim() && { tooltip: tooltip.trim() }),
        ...(!isNoopAction && reqArray.length > 0 && { requirements: reqArray }),
        ...(!isNoopAction && objArray.length > 0 && { objectives: objArray }),
        ...(!isNoopAction && skippable && { skippable }),
        ...(!isNoopAction && hint.trim() && { hint: hint.trim() }),
        ...(!isStateOnlyAction && formHint.trim() && { formHint: formHint.trim() }),
        ...(!isStateOnlyAction && !showMe && { showMe: false }),
        ...(!isStateOnlyAction && !doIt && { doIt: false }),
        ...(!isNoopAction && completeEarly && { completeEarly }),
        ...(!isNoopAction && verify.trim() && { verify: verify.trim() }),
        // Lazy render support for virtualized containers (not relevant for noop/popout)
        ...(!isStateOnlyAction && lazyRender && { lazyRender }),
        ...(!isStateOnlyAction && lazyRender && scrollContainer.trim() && { scrollContainer: scrollContainer.trim() }),
        // Navigate: guide to open after navigation
        ...(action === 'navigate' && openGuide.trim() && { openGuide: openGuide.trim() }),
        // AI customization props
        ...(assistantEnabled && { assistantEnabled }),
        ...(assistantEnabled && assistantId.trim() && { assistantId: assistantId.trim() }),
        ...(assistantEnabled && { assistantType }),
      };
      onSubmit(block);
    },
    [
      initial,
      action,
      reftarget,
      targetvalue,
      targetstate,
      content,
      tooltip,
      requirements,
      objectives,
      skippable,
      hint,
      formHint,
      showMe,
      doIt,
      completeEarly,
      verify,
      lazyRender,
      scrollContainer,
      openGuide,
      assistantEnabled,
      assistantId,
      assistantType,
      onSubmit,
    ]
  );

  const handleActionChange = useCallback(
    (option: ComboboxOption<JsonInteractiveAction>) => {
      setAction(option.value);
      // Auto-add default requirements for this action type
      const suggestions = suggestDefaultRequirements(option.value, reftarget);
      if (suggestions.length > 0) {
        setRequirements((prev) => mergeRequirements(prev, suggestions));
      }
      // For popout, seed a sensible default targetvalue so the form is valid
      // out of the gate. For other actions, clear any popout-specific value
      // that wouldn't make sense (e.g. switching back to formfill).
      if (option.value === 'popout') {
        setTargetvalue((prev) => (isPopoutTargetMode(prev) ? prev : DEFAULT_POPOUT_TARGET));
      } else if (isPopoutTargetMode(targetvalue)) {
        setTargetvalue('');
      }
    },
    [reftarget, targetvalue]
  );

  // Real-time lint for the three condition-grammar fields. Debounced inside
  // the hook so per-keystroke cost is just one synchronous tokenizer pass.
  const requirementsLint = useFieldLint(requirements);
  const objectivesLint = useFieldLint(objectives);
  const verifyLint = useFieldLint(verify);

  const fixRequirementsToken = useCallback((bad: string, good: string) => {
    setRequirements((prev) => replaceTokenInConditionField(prev, bad, good));
  }, []);
  const fixObjectivesToken = useCallback((bad: string, good: string) => {
    setObjectives((prev) => replaceTokenInConditionField(prev, bad, good));
  }, []);
  const fixVerifyToken = useCallback((bad: string, good: string) => {
    setVerify((prev) => replaceTokenInConditionField(prev, bad, good));
  }, []);
  const removeRequirementsToken = useCallback((bad: string) => {
    setRequirements((prev) => removeTokenFromConditionField(prev, bad));
  }, []);
  const removeObjectivesToken = useCallback((bad: string) => {
    setObjectives((prev) => removeTokenFromConditionField(prev, bad));
  }, []);
  const removeVerifyToken = useCallback((bad: string) => {
    setVerify((prev) => removeTokenFromConditionField(prev, bad));
  }, []);

  // Swap an alternative selector into the primary reftarget position
  const promoteSelector = useCallback((alternative: string) => {
    setReftarget(alternative);
    // Clear alternatives since the primary changed
    setAlternatives([]);
    setShowAlternatives(false);
  }, []);

  // Compute alternative selectors on demand using generateFallbackSelectors
  const computeAlternatives = useCallback(() => {
    if (!reftarget.trim()) {
      return;
    }
    try {
      const resolved = resolveSelector(reftarget.trim());
      const result = querySelectorAllEnhanced(resolved);
      if (result.elements.length > 0) {
        const alts = generateFallbackSelectors(result.elements[0] as HTMLElement, reftarget.trim());
        setAlternatives(alts);
      } else {
        setAlternatives([]);
      }
    } catch {
      setAlternatives([]);
    }
    setShowAlternatives(true);
  }, [reftarget]);

  // noop actions don't require a reftarget since they're informational only
  // navigate actions use reftarget as a path, not a DOM selector
  // popout actions toggle panel mode and use targetvalue, not reftarget
  const isNoop = action === 'noop';
  const isNavigate = action === 'navigate';
  const isPopout = action === 'popout';
  const isValid =
    (isNoop || isPopout || reftarget.trim().length > 0) &&
    content.trim().length > 0 &&
    (!isPopout || isPopoutTargetMode(targetvalue.trim()));
  const showTargetValue = action === 'formfill';
  const showTargetState = action === 'highlight' || action === 'button';

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      {/* Action Type */}
      <Field label="Action Type" description="The type of interaction to perform" required>
        <Combobox options={ACTION_OPTIONS} value={action} onChange={handleActionChange} />
      </Field>

      {/* Navigation path - for navigate actions only */}
      {isNavigate && (
        <>
          <Field
            label="Navigation path"
            description="URL path to navigate to (e.g., /dashboards or /d/abc123)"
            required
          >
            <Input
              value={reftarget}
              onChange={(e) => setReftarget(e.currentTarget.value)}
              placeholder="e.g., /dashboards, /d/abc123, /explore"
            />
          </Field>
          <Field
            label="Open guide after navigation"
            description="Guide to open in sidebar after navigating (e.g., bundled:my-guide-id or a docs URL)"
          >
            <Input
              value={openGuide}
              onChange={(e) => setOpenGuide(e.currentTarget.value)}
              placeholder="e.g., bundled:my-guide, api:my-resource, https://grafana.com/docs/..."
            />
          </Field>
        </>
      )}

      {/* Popout target mode - select where the panel should end up */}
      {isPopout && (
        <Field
          label="Target panel mode"
          description="Whether to undock the guide into a floating window or dock it back into the sidebar"
          required
        >
          <Combobox
            options={POPOUT_TARGET_OPTIONS}
            value={isPopoutTargetMode(targetvalue) ? targetvalue : DEFAULT_POPOUT_TARGET}
            onChange={(option) => setTargetvalue(option.value)}
          />
        </Field>
      )}

      {/* Target Selector with DOM Picker - hidden for noop, navigate, and popout actions */}
      {!isNoop && !isNavigate && !isPopout && (
        <>
          <Field label="Target selector" description="CSS selector or Grafana selector for the target element" required>
            <div className={styles.selectorField}>
              <Input
                value={reftarget}
                onChange={(e) => setReftarget(e.currentTarget.value)}
                placeholder="e.g., button[data-testid='save'], .my-class"
                className={styles.selectorInput}
              />
              <Button
                variant="secondary"
                onClick={startPicker}
                type="button"
                icon="crosshair"
                tooltip="Click an element to capture its selector"
              >
                Pick element
              </Button>
              <Button
                variant="secondary"
                onClick={() => testSelector(reftarget, action)}
                type="button"
                icon="eye"
                tooltip="Test selector on current page"
                disabled={!reftarget}
              >
                Test
              </Button>
            </div>
          </Field>

          {/* Selector health badge */}
          {reftarget && (
            <SelectorHealthBadge reftarget={reftarget} checkTargetState={showTargetState} targetstate={targetstate} />
          )}

          {/* Test result overlay */}
          {testResult && <SelectorTestOverlay elements={testResult.elements} onDismiss={clearTest} />}

          {/* Test result text */}
          {testResult && (
            <span
              style={{
                fontSize: 12,
                color: testResult.matchCount === 1 ? '#73BF69' : testResult.matchCount === 0 ? '#F2495C' : '#FF9830',
              }}
            >
              {testResult.matchCount === 0
                ? 'No elements found on this page'
                : `${testResult.matchCount} match${testResult.matchCount !== 1 ? 'es' : ''}`}
            </span>
          )}

          {/* On-demand alternative selectors */}
          {!showAlternatives && (
            <Button
              size="sm"
              variant="secondary"
              onClick={computeAlternatives}
              type="button"
              disabled={!reftarget.trim()}
            >
              Show alternatives
            </Button>
          )}
          {showAlternatives && alternatives.length > 0 && (
            <details open>
              <summary style={{ cursor: 'pointer', fontSize: 12, color: '#8e8e8e' }}>
                Alternative selectors ({alternatives.length})
              </summary>
              {alternatives.map((alt, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
                  <code style={{ flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis' }}>{alt}</code>
                  <Button size="sm" variant="secondary" onClick={() => promoteSelector(alt)} type="button">
                    Use this
                  </Button>
                </div>
              ))}
            </details>
          )}
          {showAlternatives && alternatives.length === 0 && (
            <span style={{ fontSize: 12, color: '#8e8e8e' }}>No alternative selectors found for this element.</span>
          )}
        </>
      )}

      {/* Desired end state (for toggle targets) */}
      {showTargetState && (
        <Field
          label="Target state"
          description="For toggles, switches and expanders. The step reads the control and only clicks when the state differs, so it is safe to re-run. Leave blank to click unconditionally."
        >
          <Combobox
            options={TARGET_STATE_OPTIONS}
            value={targetstate}
            onChange={(option) => setTargetstate(option?.value ?? '')}
            placeholder="Click unconditionally"
            createCustomValue
          />
        </Field>
      )}

      {/* Target Value (for formfill) */}
      {showTargetValue && (
        <>
          <Field
            label="Value to fill"
            description="The value to enter into the form field. Supports regex patterns: ^pattern, pattern$, or /pattern/flags"
            required
          >
            <Input
              value={targetvalue}
              onChange={(e) => setTargetvalue(e.currentTarget.value)}
              placeholder="e.g., my-dashboard-name or ^https:// (regex)"
            />
          </Field>

          <Field label="Validation hint" description="Hint shown when form validation fails (for regex patterns)">
            <Input
              value={formHint}
              onChange={(e) => setFormHint(e.currentTarget.value)}
              placeholder="e.g., URL must start with https://"
            />
          </Field>
        </>
      )}

      {/* Content */}
      <Field label="Description" description="Markdown description shown to the user" required>
        <TextArea
          value={content}
          onChange={(e) => setContent(e.currentTarget.value)}
          rows={3}
          placeholder="Click the **Save** button to save your changes."
        />
      </Field>

      {/* Tooltip - hidden for noop and popout actions (they have no element to highlight) */}
      {!isNoop && !isPopout && (
        <Field label="Tooltip" description="Tooltip shown when highlighting the element">
          <Input
            value={tooltip}
            onChange={(e) => setTooltip(e.currentTarget.value)}
            placeholder="Optional tooltip text"
          />
        </Field>
      )}

      {/* Requirements - hidden for noop actions */}
      {!isNoop && (
        <Field label="Requirements" description="Conditions that must be met before this step runs">
          <ConditionChipsField
            value={requirements}
            onChange={setRequirements}
            mode="requirements"
            testId="interactive-block-requirements"
          />
        </Field>
      )}
      {!isNoop && (
        <ConditionLintMessages
          diagnostics={requirementsLint}
          onApplyFix={fixRequirementsToken}
          onRemoveToken={removeRequirementsToken}
          testId="interactive-block-requirements-lint"
        />
      )}
      {!isNoop && (
        <SuggestedRequirementsRow
          action={action}
          reftarget={reftarget}
          requirements={requirements}
          onApply={setRequirements}
        />
      )}

      {/* Button Visibility - hidden for noop actions */}
      {/* Navigate actions always show "Go there" button, no "Show me" option */}
      {/* Popout actions are single-button "Dock"/"Undock" toggles */}
      {!isNoop && !isNavigate && !isPopout && (
        <div className={styles.section}>
          <div className={styles.sectionTitle}>Button visibility</div>
          <Stack direction="row" gap={2}>
            <Checkbox
              className={styles.checkbox}
              label="Show 'Show me' button"
              checked={showMe}
              onChange={(e) => setShowMe(e.currentTarget.checked)}
            />
            <Checkbox
              className={styles.checkbox}
              label="Show 'Do it' button"
              checked={doIt}
              onChange={(e) => setDoIt(e.currentTarget.checked)}
            />
          </Stack>
        </div>
      )}

      {/* Advanced Options - hidden for noop actions */}
      {!isNoop && (
        <>
          <div className={styles.section}>
            <div className={styles.sectionTitle}>Advanced options</div>
            <Stack direction="column" gap={1} alignItems="flex-start">
              <Checkbox
                className={styles.checkbox}
                label="Skippable (can be skipped if requirements fail)"
                checked={skippable}
                onChange={(e) => setSkippable(e.currentTarget.checked)}
              />
              {/* completeEarly doesn't apply to popout - it's already a discrete state change */}
              {!isPopout && (
                <Checkbox
                  className={styles.checkbox}
                  label="Complete early (mark complete before action)"
                  description="Marks the step as done immediately, before the action executes"
                  checked={completeEarly}
                  onChange={(e) => setCompleteEarly(e.currentTarget.checked)}
                />
              )}
              {/* Lazy render only applies to actions with DOM elements */}
              {!isNavigate && !isPopout && (
                <Checkbox
                  className={styles.checkbox}
                  label="Element may be off-screen (scroll to find)"
                  description="Enable if the target is in a long list that requires scrolling"
                  checked={lazyRender}
                  onChange={(e) => setLazyRender(e.currentTarget.checked)}
                />
              )}
            </Stack>
          </div>

          {/* Lazy Render Scroll Container - only for non-navigate, non-popout actions */}
          {lazyRender && !isNavigate && !isPopout && (
            <Field
              label="Scroll container"
              description="CSS selector for the scroll container (default: .scrollbar-view)"
            >
              <div className={styles.selectorField}>
                <Input
                  value={scrollContainer}
                  onChange={(e) => setScrollContainer(e.currentTarget.value)}
                  placeholder=".scrollbar-view"
                  className={styles.selectorInput}
                />
                <Button
                  variant="secondary"
                  onClick={() => {
                    onPickerModeChange?.(true, (selector: string) => {
                      setScrollContainer(selector);
                    });
                  }}
                  type="button"
                  icon="crosshair"
                  tooltip="Click an element to capture its selector"
                >
                  Pick Element
                </Button>
              </div>
            </Field>
          )}

          {/* Hint (for skippable) */}
          {skippable && (
            <Field label="Hint" description="Hint shown when step cannot be completed">
              <Input
                value={hint}
                onChange={(e) => setHint(e.currentTarget.value)}
                placeholder="This step requires..."
              />
            </Field>
          )}

          {/* Verify */}
          <Field label="Verify" description="Post-action verification requirement (e.g., on-page:/dashboard)">
            <Input
              value={verify}
              onChange={(e) => setVerify(e.currentTarget.value)}
              placeholder="e.g., on-page:/dashboards"
            />
          </Field>
          <ConditionLintMessages
            diagnostics={verifyLint}
            onApplyFix={fixVerifyToken}
            onRemoveToken={removeVerifyToken}
            testId="interactive-block-verify-lint"
          />

          {/* Objectives (optional) */}
          <Field
            label="Objectives"
            description="Post-conditions checked after this step. If they're already met when the step starts, the step is skipped — useful for destructive actions and idempotent operations."
          >
            <ConditionChipsField
              value={objectives}
              onChange={setObjectives}
              mode="objectives"
              testId="interactive-block-objectives"
            />
          </Field>
          <ConditionLintMessages
            diagnostics={objectivesLint}
            onApplyFix={fixObjectivesToken}
            onRemoveToken={removeObjectivesToken}
            testId="interactive-block-objectives-lint"
          />
        </>
      )}

      {/* AI Customization Section */}
      <div className={styles.section}>
        <div className={styles.sectionTitle}>AI Customization</div>
        <Field
          label="Enable AI customization"
          description="Allow users to customize this content using Grafana Assistant"
        >
          <Switch value={assistantEnabled} onChange={(e) => setAssistantEnabled(e.currentTarget.checked)} />
        </Field>

        {assistantEnabled && (
          <>
            <Field
              label="Assistant ID"
              description="Unique identifier for storing customizations (auto-generated if empty)"
            >
              <Input
                value={assistantId}
                onChange={(e) => setAssistantId(e.currentTarget.value)}
                placeholder="e.g., my-custom-query"
              />
            </Field>

            <Field label="Content type" description="Type of content being customized (affects AI prompts)">
              <Combobox
                options={ASSISTANT_TYPE_OPTIONS}
                value={assistantType}
                onChange={(option) => setAssistantType(option.value)}
              />
            </Field>
          </>
        )}
      </div>

      <div className={styles.footer}>
        {isEditing && onSwitchBlockType && (
          <div className={styles.footerLeft}>
            <TypeSwitchDropdown currentType="interactive" onSwitch={onSwitchBlockType} blockData={initialData} />
          </div>
        )}
        <Button variant="secondary" onClick={onCancel} type="button" data-testid={testIds.blockEditor.formCancelButton}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" disabled={!isValid}>
          {isEditing ? 'Update block' : 'Add block'}
        </Button>
      </div>
    </form>
  );
}

// Add display name for debugging
InteractiveBlockForm.displayName = 'InteractiveBlockForm';
