// Shared helpers for the k6 scripts: base URL, auth, load shape and the results file.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:8000';
const PASSWORD = __ENV.LOADTEST_PASSWORD;
const ORGS = parseInt(__ENV.ORGS || '10', 10);

// Ramp 10 -> 200 virtual users. QUICK=1 runs a 1-minute smoke version first.
export const RAMP = __ENV.QUICK
  ? [{ duration: '20s', target: 10 }, { duration: '30s', target: 20 }, { duration: '10s', target: 0 }]
  : [
      { duration: '30s', target: 10 },
      { duration: '1m', target: 50 },
      { duration: '1m', target: 100 },
      { duration: '1m', target: 200 },
      { duration: '1m', target: 200 },
      { duration: '30s', target: 0 },
    ];

// Logs in once per load-test org (seed_loadtest creates them) and returns refresh tokens.
// Logging in is slow on purpose (password hashing), so VUs never log in themselves:
// they swap the refresh token for an access token, which is cheap.
export function loginAll() {
  if (!PASSWORD) fail('Set LOADTEST_PASSWORD (same value used for seed_loadtest)');
  const refresh = [];
  for (let i = 1; i <= ORGS; i++) {
    const res = http.post(
      `${BASE_URL}/api/auth/login/`,
      JSON.stringify({ email: `loadtest_${i}@agritech-saas.internal`, password: PASSWORD }),
      { headers: { 'Content-Type': 'application/json' }, tags: { name: 'setup_login' } },
    );
    if (res.status !== 200) fail(`login ${i} failed: ${res.status} ${res.body}`);
    refresh.push(res.json('refresh'));
  }
  return { refresh };
}

// Access tokens live 5 minutes (simplejwt default), so each VU refreshes its own every 4.
let access = null;
let fetchedAt = 0;
export function authHeaders(data, json = true) {
  if (!access || Date.now() - fetchedAt > 4 * 60 * 1000) {
    const token = data.refresh[(__VU - 1) % data.refresh.length];
    const res = http.post(`${BASE_URL}/api/auth/refresh/`, JSON.stringify({ refresh: token }), {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'token_refresh' },
    });
    check(res, { 'refresh 200': (r) => r.status === 200 });
    access = res.json('access');
    fetchedAt = Date.now();
  }
  const headers = { Authorization: `Bearer ${access}` };
  if (json) headers['Content-Type'] = 'application/json';
  return { headers };
}

// Writes results/<scenario>-<label>.json and prints one summary line per endpoint.
export function summary(data, scenario) {
  const label = __ENV.LABEL || 'run';
  const lines = [`\n=== ${scenario} (${label}) ===`];
  const m = data.metrics;
  const fmt = (v) => (v === undefined ? '-' : v.toFixed(1));
  for (const key of Object.keys(m).sort()) {
    if (!key.startsWith('http_req_duration{name:')) continue;
    const v = m[key].values;
    lines.push(`${key.slice(23, -1).padEnd(22)} p50 ${fmt(v.med)} ms  p95 ${fmt(v['p(95)'])} ms  max ${fmt(v.max)} ms`);
  }
  const reqs = m.http_reqs ? m.http_reqs.values : {};
  const failed = m.http_req_failed ? m.http_req_failed.values.rate * 100 : 0;
  lines.push(`requests ${reqs.count}  (${fmt(reqs.rate)}/s)  errors ${failed.toFixed(2)}%  peak VUs ${m.vus_max.values.max}`);
  const text = lines.join('\n') + '\n';
  return {
    stdout: text,
    [`results/${scenario}-${label}.json`]: JSON.stringify(data, null, 2),
    [`results/${scenario}-${label}.txt`]: text,
  };
}
