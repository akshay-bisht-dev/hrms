// Seeds load-test data through the real API only (no database shortcuts): companies with an owner, employees
// invited and signed in, an office location, and a running work session per employee. Writes the tokens to
// tests/load/.data/tokens.json for k6. Needs the API, the worker (it sends the emails) and Mailpit.
//   COMPANIES=4 EMPLOYEES=50 node tests/load/seed.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { waitForEmail, linkIn } from '../e2e/helpers.mjs';

const API = process.env.API_URL ?? 'http://localhost:3000';
const COMPANIES = Number(process.env.COMPANIES ?? 4);
const EMPLOYEES = Number(process.env.EMPLOYEES ?? 50);
const PASSWORD = 'violet-tractor-91-lamp';
const RUN = Date.now();

async function call(method, path, body, token) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const login = async (email) => (await call('POST', '/auth/login', { email, password: PASSWORD })).accessToken;
const tokenOf = (url) => new URL(url).searchParams.get('token');
const pool = async (items, n, fn) => {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
};

const companies = [];
for (let c = 0; c < COMPANIES; c++) {
  const email = `load-owner-${RUN}-${c}@example.com`;
  await call('POST', '/auth/register', {
    fullName: `Load Owner ${c}`,
    email,
    password: PASSWORD,
    companyName: `Load Co ${RUN} ${c}`,
    countryCode: 'IN',
  });
  await call('POST', '/auth/verify-email', {
    token: tokenOf(linkIn(await waitForEmail(email, /Confirm your email/), '/verify-email')),
  });
  const owner = await login(email);
  const le = (await call('GET', '/companies/legal-entities', undefined, owner)).data[0];
  const office = await call('POST', '/companies/work-locations', { name: 'Office', type: 'OFFICE' }, owner);
  const roles = (await call('GET', '/tenants/roles', undefined, owner)).data;
  const employeeRole = roles.find((r) => r.systemKey === 'employee').id;
  const people = await pool([...Array(EMPLOYEES).keys()], 8, async (i) => {
    const workEmail = `load-${RUN}-${c}-${i}@example.com`;
    const e = await call(
      'POST',
      '/employees',
      {
        firstName: `Emp${i}`,
        lastName: `Co${c}`,
        legalEntityId: le.id,
        dateOfJoining: '2026-01-05',
        workEmail,
      },
      owner,
    );
    await call(
      'POST',
      '/tenants/invitations',
      { email: workEmail, roleIds: [employeeRole], employeeId: e.id },
      owner,
    );
    const token = tokenOf(linkIn(await waitForEmail(workEmail, /invited to/, 60_000), '/accept-invite'));
    await call('POST', '/auth/accept-invite', { token, fullName: `Emp${i} Co${c}`, password: PASSWORD });
    const t = await login(workEmail);
    await call('POST', '/work/sessions', { workLocationId: office.id }, t);
    return { token: t, employeeId: e.id };
  });
  companies.push({ owner, people });
  console.log(`company ${c + 1}/${COMPANIES}: ${people.length} employees with running sessions`);
}
mkdirSync(new URL('./.data/', import.meta.url), { recursive: true });
writeFileSync(
  new URL('./.data/tokens.json', import.meta.url),
  JSON.stringify({ createdAt: new Date().toISOString(), companies }),
);
console.log('wrote tests/load/.data/tokens.json');
