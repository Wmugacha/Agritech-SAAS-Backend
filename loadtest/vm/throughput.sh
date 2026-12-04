#!/bin/bash
# Celery throughput, run on the app VM:   bash vm/throughput.sh <single|csv> <jobs> <worker-concurrency>
#   e.g.  bash vm/throughput.sh single 200 1     then     bash vm/throughput.sh single 200 4
# Restarts the worker with the given concurrency, submits the jobs with k6, waits until the
# worker has finished them all, then reads jobs/minute and per-job latency from Postgres.
set -euo pipefail
MODE=${1:-single}; JOBS=${2:-200}; CONC=${3:-1}
: "${LOADTEST_PASSWORD:?export LOADTEST_PASSWORD first}"
cd "$(dirname "$0")/.."
COMPOSE="docker compose -f docker-compose.loadtest.yml"
psql() { $COMPOSE exec -T db psql -U postgres -d agritech -Atc "$1"; }

CELERY_CONCURRENCY=$CONC $COMPOSE up -d --no-deps worker
# Wait until the restarted worker answers a ping, so no job waits for a worker that's still booting
until $COMPOSE exec -T worker celery -A config inspect ping --timeout 2 >/dev/null 2>&1; do sleep 2; done

START=$(psql "select now()")
k6 run -q -e MODE="$MODE" -e JOBS="$JOBS" -e LABEL="c$CONC" jobs.js || true

echo "Waiting for the worker to finish..."
while [ "$(psql "select count(*) from predictions_soilanalysisjob
               where created_at >= '$START' and status in ('PENDING','RUNNING')")" != "0" ]; do
  sleep 5
done

RESULT=$(psql "
  select format('%s jobs (%s ok, %s failed) in %s s  =>  %s jobs/min,  job latency p50 %s s, p95 %s s',
    count(*),
    count(*) filter (where status = 'SUCCESS'),
    count(*) filter (where status = 'FAILED'),
    round(extract(epoch from max(updated_at) - min(created_at))::numeric, 1),
    round(count(*) / (extract(epoch from max(updated_at) - min(created_at)) / 60)::numeric, 1),
    round((percentile_cont(0.5) within group (order by extract(epoch from updated_at - created_at)))::numeric, 2),
    round((percentile_cont(0.95) within group (order by extract(epoch from updated_at - created_at)))::numeric, 2))
  from predictions_soilanalysisjob where created_at >= '$START'")
mkdir -p results
echo "$MODE, concurrency $CONC: $RESULT" | tee -a results/throughput.txt
