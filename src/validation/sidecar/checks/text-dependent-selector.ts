import { CONTAINER_CHILD_KEYS } from '../../../cli/utils/package-io/tree';
import { isCssSelector } from '../../../lib/dom/selector-detector';
import { formatPath } from '../../errors';
import { TEXT_DEPENDENT_SELECTOR_CODES } from '../codes';
import type { SidecarCheck, SidecarFinding } from '../types';

const CONTENT_FILE = 'content.json';
const TEXT_PSEUDO_SELECTORS = [':contains(', ':text('] as const;
const FIX = 'target the element by a data-testid or a grafana: selector instead';

type JsonPath = Array<string | number>;

/** A `grafana:` token, whole or embedded as `{grafana:...}`, resolves to a CSS selector at runtime. */
function isGrafanaToken(reftarget: string): boolean {
  return reftarget.startsWith('grafana:') || reftarget.includes('{grafana:');
}

/** The runtime's rule for an `action: button` target (`reftargetExistsCheck` in `lib/dom/dom-utils.ts`). */
function isButtonText(reftarget: string): boolean {
  return !isCssSelector(reftarget) && !isGrafanaToken(reftarget);
}

type Unit = Record<string, unknown>;

// content.json can fail its schema and still reach the seam, so skip anything that is not an object.
const isUnit = (value: unknown): value is Unit => typeof value === 'object' && value !== null;

function checkTarget({ action, reftarget }: Unit, path: JsonPath): SidecarFinding[] {
  if (typeof reftarget !== 'string') {
    return [];
  }
  const where = [...path, 'reftarget'];
  const finding = (message: string): SidecarFinding[] => [
    {
      severity: 'error',
      code: 'text_dependent_selector',
      message: `${CONTENT_FILE}: ${formatPath(where)} ${message}, which matches only the English Grafana UI; ${FIX}`,
      path: [CONTENT_FILE, ...where.map(String)],
    },
  ];

  const pseudo = TEXT_PSEUDO_SELECTORS.find((selector) => reftarget.includes(selector));
  if (pseudo !== undefined) {
    return finding(`uses ${pseudo})`);
  }
  if (action === 'button' && isButtonText(reftarget)) {
    return finding(`clicks a button by its text "${reftarget}"`);
  }
  return [];
}

function checkBlocks(blocks: readonly unknown[], parent: JsonPath, out: SidecarFinding[]): void {
  blocks.forEach((block, index) => {
    if (!isUnit(block)) {
      return;
    }
    const path = [...parent, index];
    out.push(...checkTarget(block, path));

    const { steps } = block;
    if (Array.isArray(steps)) {
      steps.forEach((step, stepIndex) => {
        if (isUnit(step)) {
          out.push(...checkTarget(step, [...path, 'steps', stepIndex]));
        }
      });
    }
    for (const key of typeof block.type === 'string' ? (CONTAINER_CHILD_KEYS[block.type] ?? []) : []) {
      const children = block[key];
      if (Array.isArray(children)) {
        checkBlocks(children, [...path, key], out);
      }
    }
  });
}

/** Errors on a `content.json` target that only matches English UI text, in a package that ships a sidecar. */
export const textDependentSelectorCheck: SidecarCheck = {
  id: 'text-dependent-selector',
  codes: TEXT_DEPENDENT_SELECTOR_CODES,
  run: ({ content }) => {
    const findings: SidecarFinding[] = [];
    if (Array.isArray(content.blocks)) {
      checkBlocks(content.blocks, ['blocks'], findings);
    }
    return findings;
  },
};
