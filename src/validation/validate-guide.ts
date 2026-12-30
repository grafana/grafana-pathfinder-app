/**
 * Guide Validation Module
 */
import type { JsonGuide } from '../types/json-guide.types';
import { JsonGuideSchema } from '../types/json-guide.schema';
import {
  formatPath,
  formatZodErrors,
  formatErrorsAsStrings,
  formatWarningsAsStrings,
  type ValidationError,
  type ValidationWarning,
} from './errors';
import { detectUnknownFields } from './unknown-fields';
import { validateChoiceReferences } from './choice-references';
import { validateBlockConditions, type ConditionIssue } from './condition-validator';
import { customErrorMap } from './error-map';
import { findNestedSections, isPathAtOrAbove } from './nested-sections';
import { normalizeJsonGuideAliases } from './normalize-guide-aliases';
import { validateSnippetReferences } from './snippet-references';
import { validateGuidedActions } from './guided-action-validator';
import { validateGrotGuideGraphs } from './grot-guide-validator';
import { findTogglesWithoutTargetState } from './toggle-target-state';

export interface ValidationResult {
  isValid: boolean;
  errors: ValidationError[];
  warnings: ValidationWarning[];
  guide: JsonGuide | null;
}

export interface LegacyValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  guide: JsonGuide | null;
}

export interface ValidationOptions {
  strict?: boolean;
  skipUnknownFieldCheck?: boolean;
  /**
   * Advise on toggle-shaped steps without `targetstate`. Only CLI validation sets this: guide loaders treat any
   * warning as a degraded load, and the block editor reports these steps through its own lint.
   */
  adviseToggleState?: boolean;
  snippetCatalogIds?: ReadonlySet<string>;
  /**
   * When true, a leading heading in blocks[0] that duplicates the guide title
   * stays a warning instead of failing validation. Runtime guide loaders set
   * this so an already-published guide keeps rendering; authoring gates (the
   * CLI `validate` command, the block editor) leave it unset so the error
   * blocks before the guide ships.
   */
  allowDuplicateHeading?: boolean;
  /**
   * When true, a guided step carrying a verb the guided handler cannot drive
   * stays a warning instead of failing validation. Same split as
   * `allowDuplicateHeading`: runtime guide loaders set this so an already-published
   * guide keeps rendering every block that does work, authoring gates leave it
   * unset so the error blocks before the guide ships.
   */
  allowUnsupportedGuidedAction?: boolean;
  /**
   * When true, self-loops and missing result paths in grot-guide blocks stay
   * warnings instead of failing validation. Same split as `allowDuplicateHeading`:
   * runtime guide loaders set this so an already-published guide keeps rendering,
   * while authoring gates (the CLI `validate` command, the block editor, snippet
   * builders) leave it unset so the error blocks before the guide ships.
   */
  allowGrotGraphErrors?: boolean;
}
/**
 * Convert a condition issue to a validation warning.
 */
function conditionIssueToWarning(issue: ConditionIssue): ValidationWarning {
  return {
    message: `${formatPath(issue.path)}: ${issue.message}`,
    path: issue.path,
    type: 'invalid-condition',
  };
}

function extractLeadingH1(markdown: string): string | null {
  const firstLine = markdown.trim().split('\n')[0] ?? '';
  const match = firstLine.match(/^#\s+(.+)$/);
  return match ? match[1]!.trim() : null;
}

function normalizeHeadingWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[!?.,:;'"()]/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function headingDuplicatesTitle(headingText: string, title: string): boolean {
  const headingWords = normalizeHeadingWords(headingText);
  const titleWords = normalizeHeadingWords(title);
  if (headingWords.length === 0 || titleWords.length === 0) {
    return false;
  }
  const [shorter, longer] =
    headingWords.length <= titleWords.length ? [headingWords, titleWords] : [titleWords, headingWords];
  return shorter.every((word, i) => word === longer[i]);
}

export function validateGuide(data: unknown, options: ValidationOptions = {}): ValidationResult {
  // Normalize camelCase aliases before both the schema and the unknown-field check.
  const normalized = normalizeJsonGuideAliases(data);

  // 1. Zod parse - validates structure, types, nesting depth and use a custom error map for better messages
  const result = JsonGuideSchema.safeParse(normalized, { error: customErrorMap });

  if (!result.success) {
    // The union error for a nested section does not name the block; replace
    // the issues it produced with one that does.
    const nested = findNestedSections((normalized as { blocks?: unknown } | null)?.blocks);
    const kept = result.error.issues.filter((issue) => !nested.some((n) => isPathAtOrAbove(issue.path, n.path)));
    const nestedErrors = nested.map((n) => ({ message: n.message, path: n.path, code: 'nested_section' }));
    return { isValid: false, errors: [...formatZodErrors(kept), ...nestedErrors], warnings: [], guide: null };
  }

  // 2. Unknown fields check (existing) - single traversal
  const warnings: ValidationWarning[] = options.skipUnknownFieldCheck ? [] : detectUnknownFields(normalized);

  // 3. Condition validation (NEW) - only runs after Zod validates structure
  const conditionIssues = validateBlockConditions(result.data as JsonGuide);
  warnings.push(...conditionIssues.map(conditionIssueToWarning));
  warnings.push(...validateChoiceReferences(result.data as JsonGuide));

  // 4. Additional suggestions
  if (result.data.blocks.length === 0) {
    warnings.push({ message: 'Guide has no blocks', path: ['blocks'], type: 'suggestion' });
  }

  // A leading heading in blocks[0] that duplicates the guide title renders as a
  // second, redundant <h1> wherever the title is rendered separately — see
  // `allowDuplicateHeading` above.
  const advisories: ValidationWarning[] = [];
  const errors: ValidationError[] = [];

  for (const issue of validateGrotGuideGraphs(result.data as JsonGuide)) {
    const message = `${formatPath(issue.path)}: ${issue.message}`;
    if (issue.severity === 'error') {
      if (options.allowGrotGraphErrors) {
        advisories.push({ message, path: issue.path, type: 'invalid-graph' });
      } else {
        errors.push({ message, path: issue.path, code: issue.code });
      }
    } else {
      warnings.push({ message, path: issue.path, type: 'invalid-graph' });
    }
  }

  const firstBlock = (result.data as JsonGuide).blocks[0];
  if (firstBlock?.type === 'markdown') {
    const leadingHeading = extractLeadingH1(firstBlock.content);
    if (leadingHeading && headingDuplicatesTitle(leadingHeading, result.data.title)) {
      const message = `blocks[0] starts with a heading ("${leadingHeading}") that duplicates the guide title; remove it or word it differently from the title.`;
      if (options.allowDuplicateHeading) {
        advisories.push({ message, path: ['blocks', 0], type: 'suggestion' });
      } else {
        errors.push({ message, path: ['blocks', 0], code: 'duplicate_heading' });
      }
    }
  }

  // A guided step whose verb the handler cannot drive fails at runtime with no
  // validation signal — see `allowUnsupportedGuidedAction` above.
  for (const issue of validateGuidedActions(result.data as JsonGuide)) {
    const message = `${formatPath(issue.path)}: ${issue.message}`;
    if (options.allowUnsupportedGuidedAction) {
      advisories.push({ message, path: issue.path, type: 'suggestion' });
    } else {
      errors.push({ message, path: issue.path, code: 'unsupported_guided_action' });
    }
  }

  // An advisory, so strict mode never turns it into a failure: the selector only looks like a toggle.
  if (options.adviseToggleState) {
    advisories.push(
      ...findTogglesWithoutTargetState(result.data as JsonGuide).map(({ message, path }): ValidationWarning => ({
        message: `${formatPath(path)}: ${message}`,
        path,
        type: 'toggle-state',
      }))
    );
  }

  errors.push(...validateSnippetReferences(result.data as JsonGuide, options.snippetCatalogIds));

  // 5. Strict mode - promote all warnings to errors
  if (options.strict && warnings.length > 0) {
    errors.push(...warnings.map((w) => ({ message: w.message, path: w.path, code: 'strict' })));
    return { isValid: false, errors, warnings: advisories, guide: null };
  }

  if (errors.length > 0) {
    return { isValid: false, errors, warnings: [...warnings, ...advisories], guide: null };
  }

  return { isValid: true, errors: [], warnings: [...warnings, ...advisories], guide: result.data as JsonGuide };
}

export function validateGuideFromString(jsonString: string, options: ValidationOptions = {}): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString);
  } catch {
    return {
      isValid: false,
      errors: [{ message: 'The file does not contain valid JSON', path: [], code: 'invalid_json' }],
      warnings: [],
      guide: null,
    };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {
      isValid: false,
      errors: [{ message: 'JSON must be an object with id, title, and blocks', path: [], code: 'invalid_type' }],
      warnings: [],
      guide: null,
    };
  }
  return validateGuide(parsed, options);
}

export function toLegacyResult(result: ValidationResult): LegacyValidationResult {
  return {
    isValid: result.isValid,
    errors: formatErrorsAsStrings(result.errors),
    warnings: formatWarningsAsStrings(result.warnings),
    guide: result.guide,
  };
}
