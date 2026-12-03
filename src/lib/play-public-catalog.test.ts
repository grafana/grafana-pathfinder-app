import { isPlayPublicCatalogHost } from './play-public-catalog';

it.each(['play.grafana.org', 'playdev.grafana.net'])('enables public demo browsing on %s', (hostname) => {
  expect(isPlayPublicCatalogHost(hostname)).toBe(true);
});

it.each(['customer.grafana.net', 'localhost', 'play.grafana.org.example.com', 'other.playdev.grafana.net', ''])(
  'keeps existing settings behavior on %s',
  (hostname) => {
    expect(isPlayPublicCatalogHost(hostname)).toBe(false);
  }
);
