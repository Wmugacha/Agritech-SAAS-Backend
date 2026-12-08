// Job throughput: submits prediction jobs as fast as the API accepts them.
//   k6 run -e MODE=single|csv -e JOBS=200 -e VUS=5 -e LOADTEST_PASSWORD=... jobs.js
// k6 only measures the submit side (validation, resampling, quota check, enqueue).
// The worker side (jobs/minute) is read from the database by vm/throughput.sh,
// so polling for results doesn't add load to the web server during the test.
import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL, authHeaders, loginAll, summary } from './lib/common.js';

const MODE = __ENV.MODE || 'single';
const WAVELENGTHS = 2380;
const CSV_ROWS = parseInt(__ENV.CSV_ROWS || '100', 10);

export const options = {
  scenarios: {
    submit: {
      executor: 'shared-iterations',
      vus: parseInt(__ENV.VUS || '5', 10),
      iterations: parseInt(__ENV.JOBS || '200', 10),
      maxDuration: '20m',
    },
  },
  thresholds: { http_req_failed: ['rate<0.01'], 'http_req_duration{name:submit_job}': ['p(95)<5000'] },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

function spectrum() {
  // A smooth absorbance curve with noise, same shape as real MIR spectra
  const row = new Array(WAVELENGTHS);
  for (let i = 0; i < WAVELENGTHS; i++) row[i] = (0.8 + 0.3 * Math.sin(i / 150) + Math.random() * 0.02).toFixed(5);
  return row;
}

// Built once per VU in the init stage, not timed
const SINGLE_BODY = JSON.stringify({ spectra: spectrum().map(Number) });
const header = Array.from({ length: WAVELENGTHS }, (_, i) => (3999.053 - i * ((3999.053 - 600.0723) / (WAVELENGTHS - 1))).toFixed(3));
const CSV = [header.join(',')].concat(Array.from({ length: CSV_ROWS }, () => spectrum().join(','))).join('\n');

export function setup() {
  return loginAll();
}

export default function (data) {
  let res;
  if (MODE === 'csv') {
    res = http.post(
      `${BASE_URL}/api/predict/`,
      { spectra_file: http.file(CSV, 'spectra.csv', 'text/csv') },
      { ...authHeaders(data, false), tags: { name: 'submit_job' }, timeout: '120s' },
    );
  } else {
    res = http.post(`${BASE_URL}/api/predict/`, SINGLE_BODY, { ...authHeaders(data), tags: { name: 'submit_job' } });
  }
  check(res, { 'job accepted (201)': (r) => r.status === 201 });
}

export function handleSummary(data) {
  return summary(data, `jobs-${MODE}`);
}
