# Writing, filing, and experiment conventions

## Writing style

All UI text and documentation uses **sentence case** per the [Grafana Writers' Toolkit](https://grafana.com/docs/writers-toolkit/write/style-guide/capitalization-punctuation/#capitalization) — capitalize the first word and proper nouns only, including headings, button labels, and menu items. Product and company names are proper nouns (**Grafana**, **Loki**, **Prometheus**, **Tempo**, **Mimir**, **Alloy**, **Grafana Cloud**, **Grafana Enterprise**, **Grafana Labs**); generic terms are not (dashboard, alert, data source, panel, query, plugin).

## Filing issues

Fill out `.github/ISSUE_TEMPLATE/structured-issue.yml`, especially User impact / flow change and Acceptance criteria, and apply `needs-review` plus type, area, and severity labels. Report security issues via [Grafana's security reporting page](https://grafana.com/legal/report-a-security-issue/), not in this repository.

## A/B experiments

Use `/create-experiment`. Only object-valued flags carrying a `variant` field emit exposure events; a boolean experiment flag silently produces no readout.

## Tech-debt audits

Use `/techdebt <subsystem>` against a concrete target; add `--suggestive` for lower-confidence candidates.
