import { readFileSync } from 'fs';
import { join } from 'path';

const FIXTURE_DIR = join(__dirname, '..', 'docs-retrieval', '__fixtures__', 'learn-presentation');

/** Published Learn files committed under `__fixtures__/learn-presentation`; `SOURCES.json` there names where each came from. */
export function readLearnFixture(name: string): string {
  return readFileSync(join(FIXTURE_DIR, name), 'utf8');
}

export const LEARN_STEP_URL =
  'https://grafana.com/docs/learning-hub/intro-to-agent-observability/02-what-agent-observability-records/07-paths-into-agent-observability/';
export const LEARN_COVER_URL = 'https://grafana.com/docs/learning-hub/get-started-grafana-cloud/';
export const LEARN_HOME_URL = 'https://grafana.com/docs/learning-hub/';
export const LEARN_MERMAID_STEP_URL =
  'https://grafana.com/docs/learning-hub/intro-to-assistant-automations/03-plan-execution/08-understand-execution-identity/';
export const LEARN_MERMAID_FIXTURE = 'step-mermaid-execution-identity.unstyled.html';
