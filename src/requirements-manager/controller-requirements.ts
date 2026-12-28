// Requirements that probe THIS tab's live DOM / URL / navigation and therefore
// cannot be evaluated from a controller tab driving a different Grafana tab.
// Session / permission requirements (is-admin, has-datasources, dashboard-exists,
// ...) are deliberately NOT listed — they reflect the user's Grafana, are valid
// from any tab, and must still gate so genuine failures surface to the user.
// Exported for the drift tripwire in controller-requirements.test.ts. When a new
// DOM/URL/navigation-probing requirement is added to the requirements checker,
// add its id here too, or it will be (wrongly) evaluated against the controller
// tab instead of stripped (F-1063-2).
import { conditionAlternatives, isGuideScopedRequirement, type ConditionInput } from '../types/requirements.types';
import { conditionTokens } from '../lib/condition-input';
export const TAB_LOCAL_REQUIREMENTS = [
  'exists-reftarget',
  'exists',
  'navmenu-open',
  'on-page',
  'form-valid',
  'workflow-ready',
];

function isTabLocal(token: string): boolean {
  return TAB_LOCAL_REQUIREMENTS.some((id) => token === id || token.startsWith(`${id}:`));
}

export function stripTabLocalRequirements(requirements: ConditionInput | undefined): ConditionInput | undefined {
  if (!requirements) {
    return requirements;
  }
  const tokens = conditionTokens(requirements).filter((token) => !isTabLocal(token));
  return typeof requirements === 'string' ? tokens.join(',') : tokens;
}

export { GUIDE_SCOPED_REQUIREMENT_PREFIXES } from '../types/requirements.types';

export function splitGuideScopedRequirements(
  requirements: ConditionInput | undefined,
  mode: 'step' | 'conditional' = 'step'
): {
  guideScoped: ConditionInput;
  remaining: ConditionInput;
} {
  const tokens = conditionTokens(requirements);
  const isGuideScoped = (token: string) =>
    mode === 'conditional'
      ? conditionAlternatives(token).every(({ requirement }) => isGuideScopedRequirement(requirement))
      : isGuideScopedRequirement(token);
  const guideScoped = tokens.filter(isGuideScoped);
  const remaining = tokens.filter((token) => !isGuideScoped(token));
  return typeof requirements === 'string' || requirements === undefined
    ? { guideScoped: guideScoped.join(','), remaining: remaining.join(',') }
    : { guideScoped, remaining };
}
