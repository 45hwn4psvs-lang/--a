#!/usr/bin/env bash
# Zaseban PostgreSQL 16 klaster za merenja (ne dira test klaster na 54329). Za razliku od testova: fsync i
# synchronous_commit su uključeni, pg_stat_statements je učitan. Samo 127.0.0.1, auth "trust", samo sintetički podaci.
#   perf/pg-perf.sh start|stop|destroy|status
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ESIR_PG_BASE="${PERF_PG_BASE:-/var/tmp/esir-perf-pg}"
export ESIR_PG_PORT="${PERF_PG_PORT:-54339}"
export ESIR_PG_DB=esir_perf
S="$HERE/../scripts/pg-test-cluster.sh"
psql_su() { psql -h 127.0.0.1 -p "$ESIR_PG_PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
case "${1:-start}" in
  start)
    bash "$S" start
    if [ "$(psql_su -tAc "show shared_preload_libraries")" != "pg_stat_statements" ]; then
      for kv in fsync=on synchronous_commit=on full_page_writes=on shared_buffers=2GB effective_cache_size=8GB \
        work_mem=8MB maintenance_work_mem=512MB max_wal_size=8GB random_page_cost=1.1 max_connections=200 \
        track_io_timing=on shared_preload_libraries=pg_stat_statements; do
        psql_su -c "ALTER SYSTEM SET ${kv%%=*} = '${kv#*=}'"
      done
      bash "$S" stop
      bash "$S" start
    fi
    ;;
  *) bash "$S" "$1" ;;
esac
