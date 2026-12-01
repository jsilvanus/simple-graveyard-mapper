#!/bin/sh
# Applies pending SQL migrations (safe to repeat), then starts the command given to the container.
set -eu
node src/server/db/migrate.js
exec "$@"
