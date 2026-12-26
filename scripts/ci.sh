#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

echo "==> Biome lint"
./node_modules/.bin/biome lint

echo "==> TypeScript checkJs"
./node_modules/.bin/tsc -p jsconfig.json --noEmit

echo "==> Node tests"
node --test test/*.test.js

if [ "$(uname -s)" = "Darwin" ]; then
  echo "==> Mac keepout & L10n checks"
  sh mac/scripts/test-keepout.sh
fi
