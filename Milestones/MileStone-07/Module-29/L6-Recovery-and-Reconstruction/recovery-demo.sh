#!/usr/bin/env bash
# Optional local demonstration. Requires an already downloaded image.
set -euo pipefail
case "${1:-16}" in
  16|18) image="postgres:${1:-16}" ;;
  *) echo "Choose 16 or 18" >&2; exit 2 ;;
esac
docker image inspect "$image" >/dev/null || { echo 'Use the recorded comparison instead.' >&2; exit 1; }
docker run --pull=never --rm --network none --user postgres -i --entrypoint bash "$image" -se <<'SHELL'
export PGHOST=/tmp PGDATABASE=postgres PGDATA=/tmp/recovery_demo
initdb --auth-local=trust --auth-host=reject --no-locale -E UTF8 >/dev/null
start_server() {
  pg_ctl -l /tmp/pglog -o "-c listen_addresses='' -k /tmp" -w start >/dev/null
}
start_server
psql -XqAt -v ON_ERROR_STOP=1 -c 'show server_version; show fsync; create table changes(v int)'
for mode in on off; do
  psql -XqAt -v ON_ERROR_STOP=1 <<SQL
truncate changes;
insert into changes values (180000);
begin;
set local synchronous_commit=$mode;
insert into changes values (-100000);
commit;
select '$mode', 'acknowledged poisha',sum(v) from changes;
SQL
  pg_ctl -m immediate -w stop >/dev/null
  start_server
  psql -XqAt -v ON_ERROR_STOP=1 -c "select '$mode','recovered poisha',sum(v) from changes"
done
grep 'automatic recovery' /tmp/pglog
echo 'Timing affects asynchronous survival. This stopped a disposable database process only.'
pg_ctl -m fast -w stop >/dev/null
SHELL
