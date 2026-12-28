#!/bin/sh
# Wait for Postgres, apply the schema, seed if the DB is empty, then run CMD.
set -e

: "${DATABASE_URL:?DATABASE_URL must be set}"

echo "[entrypoint] waiting for the database..."
tries=0
until pg_isready -d "$DATABASE_URL" >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -gt 60 ]; then echo "[entrypoint] database did not become ready" >&2; exit 1; fi
  sleep 1
done
echo "[entrypoint] database is ready"

echo "[entrypoint] applying schema (migrate)..."
node scripts/migrate.js

# Seed only when there are no users yet, so restarts don't duplicate data.
HAS_USERS=$(node -e "const{Pool}=require('pg');const p=new Pool({connectionString:process.env.DATABASE_URL});p.query('SELECT 1 FROM users LIMIT 1').then(r=>{console.log(r.rowCount);process.exit(0)}).catch(()=>{console.log(0);process.exit(0)})")
if [ "$HAS_USERS" = "0" ]; then
  echo "[entrypoint] empty database -> seeding..."
  node scripts/seed.js
else
  echo "[entrypoint] database already seeded -> skipping seed"
fi

echo "[entrypoint] starting: $*"
exec "$@"
