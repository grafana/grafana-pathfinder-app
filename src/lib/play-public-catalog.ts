// Anonymous SDK routing gap: https://raintank-corp.slack.com/archives/C0BQSKW0GN8/p1796166701288049
export function isPlayPublicCatalogHost(hostname = window.location.hostname): boolean {
  return hostname === 'play.grafana.org' || hostname === 'playdev.grafana.net';
}
