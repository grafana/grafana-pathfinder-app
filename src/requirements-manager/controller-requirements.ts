// Requirements that probe THIS tab's live DOM / URL / navigation and therefore
// cannot be evaluated from a controller tab driving a different Grafana tab.
// Session / permission requirements (is-admin, has-datasources, dashboard-exists,
// ...) are deliberately NOT listed — they reflect the user's Grafana, are valid
// from any tab, and must still gate so genuine failures surface to the user.
// Exported for the drift tripwire in controller-requirements.test.ts. When a new
// DOM/URL/navigation-probing requirement is added to the requirements checker,
// add its id here too, or it will be (wrongly) evaluated against the controller
// tab instead of stripped (F-1063-2).
import { conditionAlternatives, type ConditionInput } from '../types/requirements.types';
import { conditionTokens } from '../lib/condition-input';
export const TAB_LOCAL_REQUIREMENTS = [
  'exists-reftarget',
  'exists',
  'navmenu-open',
  'on-page',
  'form-valid',
  'workflow-ready',
];

// A negated or alternative token is tab-local as soon as one requirement in it is.
function isTabLocal(token: string): boolean {
  return conditionAlternatives(token).some(({ requirement }) =>
    TAB_LOCAL_REQUIREMENTS.some((id) => requirement === id || requirement.startsWith(`${id}:`))
  );
}

export function stripTabLocalRequirements(requirements: ConditionInput | undefined): ConditionInput | undefined {
  if (!requirements) {
    return requirements;
  }
  const tokens = conditionTokens(requirements).filter((token) => !isTabLocal(token));
  return typeof requirements === 'string' ? tokens.join(',') : tokens;
}

// Requirements answered from per-guide state that only the renderer owning the
// step can resolve: `var-` reads `guideResponseStorage` under that renderer's
// guide id, and `section-completed:` reads `sectionDoneStorage` under the
// content key — plus a DOM fallback over sections that are rendered on the
// controller, not on the live tab. Round-tripping either would resolve it
// against whichever guide the live tab happens to have open, so the controller
// evaluates them itself and ANDs the verdict with the live tab's (#1574).
export const GUIDE_SCOPED_REQUIREMENT_PREFIXES = ['var-', 'section-completed:'];

// Every alternative must be guide-scoped: a mixed token cannot be split across the two tabs.
function isGuideScoped(token: string): boolean {
  const alternatives = conditionAlternatives(token);
  return (
    alternatives.length > 0 &&
    alternatives.every(({ requirement }) =>
      GUIDE_SCOPED_REQUIREMENT_PREFIXES.some((prefix) => requirement.startsWith(prefix))
    )
  );
}

export function splitGuideScopedRequirements(requirements: ConditionInput | undefined): {
  guideScoped: ConditionInput;
  remaining: ConditionInput;
} {
  const tokens = conditionTokens(requirements);
  const guideScoped = tokens.filter(isGuideScoped);
  const remaining = tokens.filter((token) => !isGuideScoped(token));
  return typeof requirements === 'string' || requirements === undefined
    ? { guideScoped: guideScoped.join(','), remaining: remaining.join(',') }
    : { guideScoped, remaining };
}
