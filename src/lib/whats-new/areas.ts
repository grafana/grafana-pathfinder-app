export type WhatsNewAreaId = 'dashboards' | 'alerting' | 'irm' | 'kubernetes' | 'frontend_observability';

export interface WhatsNewArea {
  id: WhatsNewAreaId;
  /** What's New feed tags, from the website's fixed vocabulary. */
  tags: readonly string[];
  /** Grafana route prefixes, matched on whole path segments. */
  pathPrefixes: readonly string[];
  /** Set to true to stop this area's entries from showing anywhere. */
  optedOut: boolean;
}

export const WHATS_NEW_AREAS: readonly WhatsNewArea[] = [
  {
    id: 'dashboards',
    tags: ['Dashboards and visualizations'],
    pathPrefixes: ['/dashboards', '/dashboard', '/d'],
    optedOut: false,
  },
  {
    id: 'alerting',
    tags: ['Alerting'],
    pathPrefixes: ['/alerting'],
    optedOut: false,
  },
  {
    id: 'irm',
    tags: ['IRM'],
    pathPrefixes: ['/a/grafana-irm-app', '/a/grafana-oncall-app', '/a/grafana-incident-app'],
    optedOut: false,
  },
  {
    id: 'kubernetes',
    tags: ['Kubernetes Monitoring'],
    pathPrefixes: ['/a/grafana-k8s-app'],
    optedOut: false,
  },
  {
    id: 'frontend_observability',
    tags: ['Frontend Observability'],
    pathPrefixes: ['/a/grafana-kowalski-app'],
    optedOut: false,
  },
];

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

export function areaForPath(path: string, areas: readonly WhatsNewArea[] = WHATS_NEW_AREAS): WhatsNewArea | undefined {
  return areas.find((area) => area.pathPrefixes.some((prefix) => matchesPrefix(path, prefix)));
}
