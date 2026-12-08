-- The 10 queries with the most total time since the last reset.
-- Run on the app VM:  docker compose -f docker-compose.loadtest.yml exec -T db psql -U postgres -d agritech < vm/top-queries.sql
-- Reset between runs: ... psql -U postgres -d agritech -c "select pg_stat_statements_reset()"
create extension if not exists pg_stat_statements;
select round(total_exec_time::numeric) as total_ms,
       calls,
       round(mean_exec_time::numeric, 2) as mean_ms,
       round((100 * total_exec_time / sum(total_exec_time) over ())::numeric, 1) as pct,
       left(regexp_replace(query, '\s+', ' ', 'g'), 160) as query
from pg_stat_statements
where query not ilike '%pg_stat_statements%'
order by total_exec_time desc
limit 10;
