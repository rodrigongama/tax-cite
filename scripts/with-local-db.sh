#!/usr/bin/env bash
# Runs a command against the local Docker database, whatever .env says.
# Variables already in the environment win over .env, so this is enough to
# leave a DATABASE_URL that points at Neon alone.
#
#   scripts/with-local-db.sh npm run eval:retrieval
#   scripts/with-local-db.sh npm run start:dev
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/with-local-db.sh <command...>" >&2
  exit 1
fi

# Same credentials as docker-compose.yml.
export DATABASE_URL="postgresql://taxcite:taxcite@localhost:5432/taxcite"
# drizzle.config.ts prefers this one when it is set.
unset DATABASE_URL_UNPOOLED

exec "$@"
