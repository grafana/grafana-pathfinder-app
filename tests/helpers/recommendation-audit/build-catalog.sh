#!/usr/bin/env bash
set -euo pipefail

tutorials=${1:?Supply the interactive-tutorials checkout}
output=${2:?Supply a new local output directory}
mkdir -m 700 "$output"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
for dir in "$tutorials"/*/; do
  case "$(basename "$dir")" in
    pathfinder-app|docs|shared|guides|packages|courses|spotlight|achievements) continue ;;
  esac
  cp -R "${dir%/}" "$stage/"
done
node dist/cli/cli/index.js build-stats "$stage"
node dist/cli/cli/index.js build-repository "$stage" -o "$output/repository.json"
python3 "$tutorials/.github/scripts/build_spotlights.py" "$tutorials/spotlight" "$output/repository.json" "$output/spotlights.json"
