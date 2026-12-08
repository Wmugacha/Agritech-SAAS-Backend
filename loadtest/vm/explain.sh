#!/bin/bash
# EXPLAIN ANALYZE for the queries behind the three API scenarios, for one load-test org.
# Run on the app VM (or locally against the same data):   bash vm/explain.sh > results/explain-<label>.txt
set -euo pipefail
cd "$(dirname "$0")/.."
psql() { docker compose -f docker-compose.loadtest.yml exec -T db psql -U postgres -d agritech "$@"; }

ORG=$(psql -Atc "select m.organization_id from organizations_membership m
                 join accounts_user u on u.id = m.user_id
                 where u.email = 'loadtest_1@agritech-saas.internal'")
MONTH_START=$(psql -Atc "select date_trunc('month', now())")

run() {
  echo "=== $1"
  psql -c "explain (analyze, buffers, costs off) $2"
}

run "list predictions, page 1 (ORDER BY created_at DESC LIMIT 20)" \
  "select id, status, created_at from predictions_soilanalysisjob
   where organization_id = '$ORG' order by created_at desc limit 20"
run "list predictions, total count for pagination" \
  "select count(*) from predictions_soilanalysisjob where organization_id = '$ORG'"
run "dashboard: jobs this month (as the view writes it today)" \
  "select count(*) from predictions_soilanalysisjob where organization_id = '$ORG'
   and extract(month from created_at) = extract(month from now())
   and extract(year from created_at) = extract(year from now())"
run "dashboard: average SOM" \
  "select avg((predicted_properties ->> 'SOM')::double precision)
     filter (where jsonb_typeof(predicted_properties -> 'SOM') = 'number')
   from predictions_soilanalysisjob where organization_id = '$ORG'"
run "dashboard: jobs by status" \
  "select status, count(id) from predictions_soilanalysisjob where organization_id = '$ORG' group by status"
run "dashboard AFTER the optimization: everything in one pass" \
  "select count(id),
          count(id) filter (where created_at >= '$MONTH_START'),
          avg((predicted_properties ->> 'SOM')::double precision)
            filter (where jsonb_typeof(predicted_properties -> 'SOM') = 'number'),
          count(id) filter (where status = 'PENDING'), count(id) filter (where status = 'RUNNING'),
          count(id) filter (where status = 'SUCCESS'), count(id) filter (where status = 'FAILED')
   from predictions_soilanalysisjob where organization_id = '$ORG'"
run "quota check on submit (billable jobs this month)" \
  "select count(*) from predictions_soilanalysisjob where organization_id = '$ORG'
   and is_billable and created_at >= '$MONTH_START'"
