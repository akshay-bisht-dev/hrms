// k6 load test against the non-functional targets (Phase 1, 01 §4): p95 < 300 ms for reads, < 500 ms for
// writes, and the heartbeat rate of the design point (≈250/s for 15,000 agents at one signal a minute).
// Run (after seed.mjs), with the API started without --watch and with a higher sign-in limit:
//   docker run --rm --network host -v "$PWD/tests/load:/load" grafana/k6:1.3.0 run /load/hrms.k6.js
import http from 'k6/http';
import { check } from 'k6';

const DATA = JSON.parse(open('./.data/tokens.json'));
// Several API instances (like tasks behind the load balancer): API_URLS=http://localhost:3000,http://localhost:3001
const APIS = (__ENV.API_URLS || __ENV.API_URL || 'http://localhost:3000').split(',');
const api = () => APIS[Math.floor(Math.random() * APIS.length)];
const DURATION = __ENV.DURATION || '3m';
const people = DATA.companies.flatMap((c) => c.people);
const owners = DATA.companies.map((c) => c.owner);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const auth = (t, kind) => ({
  headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
  tags: { kind },
});

const rate = (name, dflt) => Number(__ENV[name] ?? dflt);
const scenario = (r, exec, vus) => ({
  executor: 'constant-arrival-rate',
  rate: r,
  timeUnit: '1s',
  duration: DURATION,
  preAllocatedVUs: vus,
  maxVUs: vus * 4,
  exec,
});
const SCENARIOS = Object.fromEntries(
  [
    ['heartbeats', rate('HB_RATE', 250), 'heartbeat', 100],
    ['reads', rate('READ_RATE', 100), 'read', 50],
    ['writes', rate('WRITE_RATE', 20), 'write', 20],
  ]
    .filter(([, r]) => r > 0)
    .map(([name, r, exec, vus]) => [name, scenario(r, exec, vus)]),
);

export const options = {
  discardResponseBodies: true,
  scenarios: SCENARIOS,
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<300'],
    'http_req_duration{kind:write}': ['p(95)<500'],
    'http_req_duration{kind:heartbeat}': ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
  },
};

export function heartbeat() {
  const r = http.post(
    `${api()}/api/v1/work/sessions/current/heartbeat`,
    '{}',
    auth(pick(people).token, 'heartbeat'),
  );
  check(r, { 'heartbeat 200': (x) => x.status === 200 });
}

const READS = [
  (p) => [`/auth/me`, p.token],
  (p) => [`/work/me/status`, p.token],
  (p) => [`/notifications/unread-count`, p.token],
  (p) => [`/leaves/balances/me`, p.token],
  () => [`/employees?limit=25`, pick(owners)],
  () => [`/dashboards/remote-work`, pick(owners)],
  () => [`/reports/analytics`, pick(owners)],
];
export function read() {
  const [path, token] = pick(READS)(pick(people));
  const r = http.get(`${api()}/api/v1${path}`, auth(token, 'read'));
  check(r, { 'read 200': (x) => x.status === 200 });
}

export function write() {
  const p = pick(people);
  const r = http.post(
    `${api()}/api/v1/tasks`,
    JSON.stringify({ title: `Load task ${Date.now()}`, priority: 'LOW' }),
    auth(p.token, 'write'),
  );
  check(r, { 'write 201': (x) => x.status === 201 });
}
