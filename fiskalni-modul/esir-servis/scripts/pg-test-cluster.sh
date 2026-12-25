#!/usr/bin/env bash
# Privremeni lokalni PostgreSQL 16 klaster za testove (bez Docker-a). Samo za razvoj: auth je "trust",
# sluša samo 127.0.0.1, fsync je isključen. Ne koristiti ni za šta što ima stvarne podatke.
#
#   scripts/pg-test-cluster.sh start     pravi klaster (ako ga nema), pokreće ga, pravi uloge i bazu
#   scripts/pg-test-cluster.sh env       ispisuje `export ...` za testove (ESIR_TEST_*_URL)
#   scripts/pg-test-cluster.sh stop      zaustavlja klaster (podaci ostaju)
#   scripts/pg-test-cluster.sh destroy   zaustavlja i briše sve
#   scripts/pg-test-cluster.sh status
#
# Podešavanje (env): ESIR_PG_BASE (podrazumevano <repo>/.pg-test), ESIR_PG_PORT (54329), ESIR_PG_BIN
# (podrazumevano /usr/lib/postgresql/16/bin). Kao root se klaster pokreće kroz korisnika `postgres`
# (PostgreSQL odbija da radi kao root), pa ESIR_PG_BASE mora biti dostupan tom korisniku.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="${ESIR_PG_BASE:-$HERE/../.pg-test}"
mkdir -p "$BASE"
BASE="$(cd "$BASE" && pwd)"
PORT="${ESIR_PG_PORT:-54329}"
BIN="${ESIR_PG_BIN:-/usr/lib/postgresql/16/bin}"
DATA="$BASE/data"
LOG="$BASE/postgres.log"
DB="${ESIR_PG_DB:-esir}"

run() {
  if [ "$(id -u)" = "0" ]; then
    runuser -u postgres -- "$@"
  else
    "$@"
  fi
}

if [ "$(id -u)" = "0" ]; then
  chown postgres:postgres "$BASE"
fi

is_running() { run "$BIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; }

psql_admin() { run "$BIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -X -q "$@"; }

cmd_start() {
  if [ ! -f "$DATA/PG_VERSION" ]; then
    run "$BIN/initdb" -D "$DATA" -U postgres -A trust -E UTF8 --locale=C >/dev/null
    cat >>"$DATA/postgresql.conf" <<EOF
listen_addresses = '127.0.0.1'
port = $PORT
unix_socket_directories = '$BASE'
fsync = off
synchronous_commit = off
full_page_writes = off
max_connections = 200
log_min_messages = warning
EOF
  fi
  if ! is_running; then
    run "$BIN/pg_ctl" -D "$DATA" -l "$LOG" -w -t 60 start >/dev/null
  fi
  # Uloge i baza (idempotentno). Vlasnik šeme (esir_owner) nije superuser; aplikacija (esir_app) nije vlasnik.
  psql_admin -d postgres -f "$HERE/../db/bootstrap-roles.sql"
  if ! psql_admin -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB'" | grep -q 1; then
    psql_admin -d postgres -c "CREATE DATABASE $DB OWNER esir_owner"
    psql_admin -d postgres -c "REVOKE CONNECT ON DATABASE $DB FROM PUBLIC"
    psql_admin -d postgres -c "GRANT CONNECT ON DATABASE $DB TO esir_owner, esir_app"
  fi
}

cmd_env() {
  echo "export ESIR_TEST_OWNER_URL='postgresql://esir_owner@127.0.0.1:$PORT/$DB'"
  echo "export ESIR_TEST_APP_URL='postgresql://esir_app@127.0.0.1:$PORT/$DB'"
  echo "export ESIR_TEST_ADMIN_URL='postgresql://postgres@127.0.0.1:$PORT/postgres'"
}

case "${1:-}" in
  start) cmd_start ;;
  env) cmd_env ;;
  stop) if is_running; then run "$BIN/pg_ctl" -D "$DATA" -m fast -w stop >/dev/null; fi ;;
  destroy)
    if is_running; then run "$BIN/pg_ctl" -D "$DATA" -m immediate -w stop >/dev/null; fi
    rm -rf "$DATA" "$LOG"
    ;;
  status) if is_running; then echo running; else echo stopped; fi ;;
  *)
    echo "upotreba: $0 {start|env|stop|destroy|status}" >&2
    exit 2
    ;;
esac
