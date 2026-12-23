#!/usr/bin/env bash
# Waits until the compose Postgres has a finished hourly sweep of both accounts of the check, and fails when a sweep, or one of
# its reads, did not work. With the process id of `pnpm start` as $1, it also fails when that ends.
set -euo pipefail

sql() { docker compose exec -T postgres psql -U madison -d madison -tA -c "$1"; }
sweeps="from madison_sweeps where workspace_id = 'acme' and kind = 'hourly' and status <> 'running'"
swept=0
for _ in $(seq 50); do
  if [ -n "${1:-}" ]; then kill -0 "$1" 2>/dev/null || { echo "::error::pnpm start ended"; exit 1; }; fi
  # The table is not there until the migrations have run.
  swept=$(sql "select count(distinct customer_id) $sweeps" 2>/dev/null || true)
  [ "$swept" = 2 ] && break
  sleep 5
done
[ "$swept" = 2 ] || { echo "::error::No finished sweep of both accounts of the check"; exit 1; }
# A sweep is ok when only one of its reads worked, so each read is checked too.
sql "select customer_id, status, error, summary->'sources' $sweeps"
bad=$(sql "select count(*) $sweeps and (status <> 'ok' or coalesce(summary->'sources', '{}') = '{}' or exists (select 1 from jsonb_each(summary->'sources') source where source.value->>'status' is distinct from 'ok'))")
[ "$bad" = 0 ] || { echo "::error::A sweep failed, or one of its reads did"; exit 1; }
