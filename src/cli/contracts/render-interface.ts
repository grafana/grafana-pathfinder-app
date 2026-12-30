/**
 * The published-interface renderer.
 *
 * Produces the `HelpJson` shape directly from a command's schema. Nothing here reads
 * a Commander object, so the three facts that previously had to be guessed — value
 * type, requiredness, and whether a parameter counts as addressing — are read rather
 * than inferred.
 *
 * Two things about a published parameter are the reader's business rather than the
 * command's: what it is called (`--target-url-prefix` on a command line,
 * `targetUrlPrefix` to an agent) and whether that reader is offered it at all. Rather
 * than enumerate readers here, this module asks a `SurfaceView` — so audience stays
 * out of the contracts layer, and adding a reader is a new view object rather than a
 * new branch in every function below.
 */

import type { z } from 'zod';

import { assertExhaustive } from '../../lib/assert-exhaustive';
import { REQUIREMENT_TOKEN_CATALOGUE } from '../../types/requirements.types';
import { describeField, fieldHelpText, isRepresentableField } from '../utils/schema-options';
import { spellParams, type ParamSpelling } from '../utils/param-spelling';
import type { HelpJson, HelpJsonFlag } from '../utils/output';
import { zodDefaultValue } from '../utils/zod-internals';
import { specFields, type CommandSpec, type SpecField } from './spec';

/**
 * One reader's view of a command's parameters.
 *
 * Supplied by the surface that serves that reader: `CLI_VIEW` in the Commander
 * adapter, `agentView(command)` in the MCP binding.
 */
export interface SurfaceView {
  /** What this reader calls the parameter. */
  name(field: SpecField): string;
  /** Is this reader offered the parameter at all? */
  publishes(field: SpecField): boolean;
  /** How this reader writes a parameter another one's description refers to. */
  spell?: ParamSpelling;
  /**
   * How this reader is told about the parameter, beyond what the schema states.
   *
   * The escape hatch for guidance that is only true of one reader: "run
   * `pathfinder-cli requirements list`" is useful to a person at a shell and
   * unactionable for an agent with no such tool. Overriding here — rather than
   * writing one reader's advice into the schema, or keeping a table of corrections
   * per surface — keeps the description one declaration with one rendering each.
   */
  describe?(field: SpecField, stated: string): string;
  /**
   * Does this reader receive the whole requirement vocabulary inline?
   *
   * The other half of `describe`'s trade-off. An operator can run
   * `pathfinder-cli requirements list`, so the command line points at it and
   * stays short; an agent has no such tool and no shell, so it is handed the
   * list rather than two examples it will mistake for the whole of it.
   */
  publishesRequirementVocabulary?: boolean;
}

/**
 * Authoring parameters whose values are requirement expressions.
 *
 * A fact the two CLI surfaces share, not a fact about the runtime vocabulary:
 * `--requirements` / `--conditions` (and the same names on the agent surface)
 * take tokens. How a reader is *told* about those tokens is each view's
 * `describe` — the command line points at `requirements list`, the agent
 * surface illustrates. The runtime types module does not know about either.
 */
export function carriesRequirementTokens(paramName: string): boolean {
  return paramName === 'requirements' || paramName === 'conditions';
}

/** A short, stable sample of the vocabulary, for surfaces that can only illustrate it. */
export const REQUIREMENT_TOKEN_EXAMPLES = 'is-admin, on-page:/dashboards';

/**
 * Does this reader get the vocabulary attached to this spec's interface?
 *
 * Both halves have to hold: the reader has no way to print it for itself, and
 * the interface actually publishes a parameter that takes tokens. Checked
 * against field names rather than the view's spelling, since
 * `carriesRequirementTokens` is a fact about the schema field.
 */
function publishesVocabulary(spec: CommandSpec, view: SurfaceView): boolean {
  return (
    view.publishesRequirementVocabulary === true &&
    specFields(spec).some((entry) => isPublished(entry, view) && carriesRequirementTokens(entry.name))
  );
}

/**
 * What one reader is told about a field: what the schema states, with parameter
 * references spelled that reader's way, plus anything only that reader needs.
 */
export function describeFor(entry: SpecField, view: SurfaceView): string {
  const stated = spellParams(fieldHelpText(entry.name, entry.field), view.spell ?? ((name) => name));
  return view.describe?.(entry, stated) ?? stated;
}

/** The `valueType` a field publishes. One cascade, driven by Zod. */
function valueTypeOf(field: z.ZodType): HelpJsonFlag['valueType'] {
  const shape = describeField(field);
  switch (shape.kind) {
    case 'boolean':
      return 'boolean';
    case 'number':
      return 'number';
    case 'enum':
      return 'enum';
    case 'array-string':
    case 'array-enum':
    case 'array-object':
      return 'array';
    case 'union':
      return 'union';
    case 'string':
    case 'literal':
    case 'unsupported':
      return 'string';
    default:
      assertExhaustive(shape);
      return 'string';
  }
}

function flagFor(entry: SpecField, view: SurfaceView): HelpJsonFlag {
  const shape = describeField(entry.field);
  const valueType = valueTypeOf(entry.field);
  const fallback = zodDefaultValue(entry.field);

  return {
    // Parameter names rather than flag strings, happening once at the boundary.
    name: view.name(entry),
    valueType,
    description: describeFor(entry, view),
    // Requiredness is stated on every parameter rather than implied by which
    // bucket it lands in. The buckets cannot carry it: `addressing` is a
    // grouping, and a required addressing parameter (`add-step`'s `parent`)
    // would otherwise be indistinguishable from an optional one.
    required: !shape.optional,
    // A repeatable enum publishes both facts: `valueType: 'array'` says send a
    // list, `enum` says what may be in it.
    ...(shape.kind === 'enum' || shape.kind === 'array-enum' ? { enum: shape.values } : {}),
    // Parallel to `enum`: `valueType: 'union'` says the parameter is one of
    // several types, `unionOf` says which, so an agent knows to send a string
    // or a boolean without decoding "union" as a type name.
    ...(shape.kind === 'union' ? { unionOf: shape.branches } : {}),
    ...(shape.kind === 'array-string' || shape.kind === 'array-enum' ? { repeatable: true } : {}),
    ...(shape.kind === 'array-object' ? { itemType: 'object' } : {}),
    ...(shape.kind === 'array-string' && shape.acceptsSingle ? { acceptsSingle: true } : {}),
    ...(fallback.present && !(Array.isArray(fallback.value) && fallback.value.length === 0)
      ? { default: fallback.value }
      : {}),
  };
}

function isPublished(entry: SpecField, view: SurfaceView): boolean {
  // A field with no flag spelling cannot be supplied on any path, so no view gets
  // to publish it.
  if (!isRepresentableField(entry.field)) {
    return false;
  }
  return view.publishes(entry);
}

/** Render a spec's parameter interface for one reader. */
export function renderInterface(spec: CommandSpec, view: SurfaceView): HelpJson {
  const required: HelpJsonFlag[] = [];
  const optional: HelpJsonFlag[] = [];
  const addressing: HelpJsonFlag[] = [];

  for (const entry of specFields(spec)) {
    if (!isPublished(entry, view)) {
      continue;
    }
    const flag = flagFor(entry, view);
    if (entry.policy.role === 'addressing') {
      addressing.push(flag);
    } else if (flag.required) {
      required.push(flag);
    } else {
      optional.push(flag);
    }
  }

  const result: HelpJson = {
    command: spec.name,
    summary: spec.summary,
    required,
    optional,
    // Stated even when empty: a reader that finds the key absent cannot tell
    // "nothing is required" from "this renderer does not report requiredness",
    // and would fall back to reading the buckets — the misreading this exists
    // to remove.
    requiredParams: requiredNames(spec, view),
  };
  if (addressing.length > 0) {
    result.addressing = addressing;
  }
  if (publishesVocabulary(spec, view)) {
    result.requirementTokens = REQUIREMENT_TOKEN_CATALOGUE;
  }
  return result;
}

/**
 * Every parameter name a spec publishes to one reader, in schema field names
 * rather than the view's spelling — callers reason about the command with these,
 * they do not print them.
 */
export function publishedNames(spec: CommandSpec, view: SurfaceView): string[] {
  return specFields(spec)
    .filter((entry) => isPublished(entry, view))
    .map((entry) => entry.name);
}

/**
 * Parameter names the caller must supply, spelled the way `view` spells one —
 * `--flag` for `CLI_VIEW`, the field name for the agent surface — matching
 * `flagFor`'s `name: view.name(entry)`. Using the view's spelling here ensures
 * `requiredByType` on command groups uses the correct name alphabet.
 */
export function requiredNames(spec: CommandSpec, view: SurfaceView): string[] {
  return specFields(spec)
    .filter((entry) => isPublished(entry, view) && !describeField(entry.field).optional)
    .map((entry) => view.name(entry));
}
