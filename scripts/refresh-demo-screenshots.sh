#!/usr/bin/env bash
# Refreshes the demo screenshots in one command.
#
# It migrates the database, seeds the invented demo tenant, builds the web
# assets, starts Sigma on port 3100 and the example parish page on port 8080,
# captures every screen, then stops both servers.
#
# Usage: DATABASE_URL=postgres://... scripts/refresh-demo-screenshots.sh [output-dir]
# Default output: out/demo-screenshots (git-ignored). Demo data is invented.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT="${1:-out/demo-screenshots}"
mkdir -p "$(dirname "$OUT")" "$OUT"
: "${DATABASE_URL:?set DATABASE_URL to a demo database, not production}"
if [ "${NODE_ENV:-development}" = "production" ]; then
  echo "refusing to run with NODE_ENV=production" >&2
  exit 1
fi
export NODE_ENV="${NODE_ENV:-development}"

SIGMA_PORT=3100
EXAMPLE_PORT=8080
PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
}
trap cleanup EXIT

echo "1/5 migrate and seed the demo database"
npm run -s db:migrate
npm run -s demo:seed -- --fresh

echo "2/5 build the web assets"
npm run -s build

echo "3/5 start Sigma on port $SIGMA_PORT and the example page on port $EXAMPLE_PORT"
PORT=$SIGMA_PORT BASE_URL="http://127.0.0.1:$SIGMA_PORT" CORS_ORIGINS="http://127.0.0.1:$EXAMPLE_PORT,http://localhost:$EXAMPLE_PORT" \
  node src/server/index.js >"$OUT.sigma.log" 2>&1 &
PIDS+=($!)
python3 -m http.server "$EXAMPLE_PORT" --bind 127.0.0.1 --directory examples/embed-site \
  >"$OUT.example.log" 2>&1 &
PIDS+=($!)

for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$SIGMA_PORT/embed/v1.js" >/dev/null 2>&1; then break; fi
  sleep 1
done

echo "4/5 capture screenshots into $OUT"
DEMO_BASE_URL="http://127.0.0.1:$SIGMA_PORT" \
EXAMPLE_BASE_URL="http://127.0.0.1:$EXAMPLE_PORT" \
  node scripts/demo-screenshots.mjs "$OUT"

echo "5/5 done. Screenshots are in $OUT"
