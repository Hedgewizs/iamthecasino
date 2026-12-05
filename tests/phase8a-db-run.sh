#!/usr/bin/env bash
# Stage 8A SQL integration tests. Installs PGlite only into an isolated scratch
# directory (never the repository) and runs the real migration against Postgres
# WASM. No production credentials, psql, Docker, or network Supabase project.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="${PGLITE_HOME:-/root/.hermes/cache/scratch/phase8a-pglite}"

if [[ ! -d "$SCRATCH/node_modules/@electric-sql/pglite" ]]; then
  mkdir -p "$SCRATCH"
  npm install --prefix "$SCRATCH" --no-audit --no-fund @electric-sql/pglite@0.6.1
fi

NODE_PATH="$SCRATCH/node_modules" node --test "$ROOT/tests/test-phase8a-db.cjs"
