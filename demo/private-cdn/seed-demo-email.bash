#!/usr/bin/env bash
set -euf -o pipefail

function usage {
  cat <<EOF
Seed the local Grafana admin with a simulated verified email.
Usage:
  demo/private-cdn/seed-demo-email.bash --seed
  demo/private-cdn/seed-demo-email.bash --help
EOF
}

if [[ $# -ne 1 ]]; then
  usage
  exit 2
fi

case "${1}" in
  -h | --help) usage && exit 0 ;;
  --seed) ;;
  *) usage && exit 2 ;;
esac

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
db=$(mktemp)
trap 'rm -f "${db}"' EXIT

docker compose stop grafana
docker compose cp grafana:/var/lib/grafana/grafana.db "${db}"
count=$(sqlite3 -bail "${db}" "UPDATE user SET email='demo@grafana.com', email_verified=1 WHERE login='admin' AND email IN ('admin@localhost', 'demo@grafana.com'); SELECT changes();")
if [[ "${count}" != 1 || "$(sqlite3 -bail "${db}" 'PRAGMA integrity_check;')" != ok ]]; then
  printf 'Expected one local admin and a valid SQLite database. Grafana remains stopped.\n' >&2
  exit 1
fi
docker compose cp "${db}" grafana:/var/lib/grafana/grafana.db
docker compose start grafana
