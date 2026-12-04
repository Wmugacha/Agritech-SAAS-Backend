// API load test. Pick one scenario per run:
//   k6 run -e SCENARIO=list|dashboard|crud -e LABEL=before -e BASE_URL=http://<app-ip>:8000 \
//          -e LOADTEST_PASSWORD=... api.js
import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE_URL, RAMP, authHeaders, loginAll, summary } from './lib/common.js';

const SCENARIO = __ENV.SCENARIO || 'list';

// p95 targets are the pass/fail line printed at the end; the run continues either way.
const endpointThresholds = {
  list: { 'http_req_duration{name:list_predictions}': ['p(95)<500'] },
  dashboard: { 'http_req_duration{name:dashboard}': ['p(95)<500'] },
  // One entry per request name, so each gets its own line in the summary
  crud: Object.fromEntries(
    ['list_farms', 'create_farm', 'create_field', 'get_farm', 'update_field', 'delete_farm']
      .map((n) => [`http_req_duration{name:${n}}`, ['p(95)<500']]),
  ),
};

export const options = {
  scenarios: { [SCENARIO]: { executor: 'ramping-vus', startVUs: 0, stages: RAMP, gracefulRampDown: '10s' } },
  thresholds: { http_req_failed: ['rate<0.01'], ...endpointThresholds[SCENARIO] },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  return loginAll();
}

const ok = (name) => (r) => check(r, { [`${name} ok`]: (res) => res.status >= 200 && res.status < 300 });

function listPredictions(data) {
  // Mostly the first page, sometimes deeper pages, like someone scrolling history
  const page = Math.random() < 0.8 ? 1 : 1 + Math.floor(Math.random() * 20);
  ok('list')(http.get(`${BASE_URL}/api/predict/?page=${page}`, { ...authHeaders(data), tags: { name: 'list_predictions' } }));
}

function dashboard(data) {
  ok('dashboard')(http.get(`${BASE_URL}/api/predict/analytics/dashboard/`, { ...authHeaders(data), tags: { name: 'dashboard' } }));
}

function farmCrud(data) {
  const h = authHeaders(data);
  ok('list farms')(http.get(`${BASE_URL}/api/agronomy/farms/`, { ...h, tags: { name: 'list_farms' } }));

  const farm = http.post(`${BASE_URL}/api/agronomy/farms/`,
    JSON.stringify({ name: `k6 farm ${__VU}-${__ITER}`, location: 'Nakuru', total_area_hectares: '12.50' }),
    { ...h, tags: { name: 'create_farm' } });
  if (!ok('create farm')(farm)) return;
  const farmId = farm.json('id');

  const field = http.post(`${BASE_URL}/api/agronomy/fields/`,
    JSON.stringify({ farm: farmId, name: 'k6 block', crop_type: 'MAIZE', area_hectares: '2.00' }),
    { ...h, tags: { name: 'create_field' } });
  ok('create field')(field);

  ok('get farm')(http.get(`${BASE_URL}/api/agronomy/farms/${farmId}/`, { ...h, tags: { name: 'get_farm' } }));
  if (field.status === 201) {
    ok('update field')(http.patch(`${BASE_URL}/api/agronomy/fields/${field.json('id')}/`,
      JSON.stringify({ area_hectares: '3.00' }), { ...h, tags: { name: 'update_field' } }));
  }
  // Deleting the farm cascades to its field, so the dataset stays the same size
  ok('delete farm')(http.del(`${BASE_URL}/api/agronomy/farms/${farmId}/`, null, { ...h, tags: { name: 'delete_farm' } }));
}

const run = { list: listPredictions, dashboard, crud: farmCrud }[SCENARIO];

export default function (data) {
  run(data);
  sleep(0.5 + Math.random()); // think time: 0.5-1.5 s between actions
}

export function handleSummary(data) {
  return summary(data, SCENARIO);
}
