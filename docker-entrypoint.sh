#!/bin/sh
set -e
cd /app

# Neon / Postgres — must be passed in at runtime: docker run --env-file .env … or -e DATABASE_URL=…
case "${DATABASE_URL:-}" in
  postgresql://*|postgres://*) ;;
  *)
    echo "ERROR: DATABASE_URL must be set to a Postgres URL (postgresql://… or postgres://…)."
    echo "Example:  docker run --env-file .env -p 3003:3003 ai-drama-api"
    echo "Ensure .env has no quotes around the URL value, e.g. DATABASE_URL=postgresql://user:pass@host/db?sslmode=require"
    exit 1
    ;;
esac

# Prefer migrate deploy when migration.sql files exist; otherwise db push (first Neon bootstrap).
if find prisma/migrations -name migration.sql 2>/dev/null | head -1 | grep -q .; then
  echo "[entrypoint] prisma migrate deploy"
  pnpm exec prisma migrate deploy
else
  echo "[entrypoint] prisma db push (add prisma/migrations/*/migration.sql later and use migrate deploy only)"
  pnpm exec prisma db push
fi

exec node backend/dist/index.js
