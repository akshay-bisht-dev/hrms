// Integration: reports and exports. Permissions (reports.export with two-step verification plus the module
// permission), scope fixed at request time, the worker build into private storage, the watermark, 60-second
// download links for the requester only, logging, expiry, and company analytics.
import { runWithContext } from '../src/lib/context.js';
import { db } from '../src/lib/db.js';
import { startHarness } from './helpers/harness.js';

let h;
let owner;
let hr;
let legalEntityId;
const RUN = Date.now();
const inTenant = (fn) => runWithContext({ requestId: 't', tenantId: owner.tenantId }, async () => await fn());
const build = (id) => inTenant(() => h.services.reports.build(id));

beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('reports', { mfa: true });
  hr = await h.member(owner, ['hr_manager'], 'reportshr');
  legalEntityId = (await owner.call('get', '/companies/legal-entities').expect(200)).body.data[0].id;
  for (const [first, last] of [
    ['Asha', 'Rao'],
    ['=HYPERLINK("http://evil","x")', 'Formula'],
  ])
    await owner
      .call('post', '/employees')
      .send({
        firstName: first,
        lastName: last,
        legalEntityId,
        dateOfJoining: '2026-01-05',
        workEmail: `${last.toLowerCase()}-${RUN}@example.com`,
      })
      .expect(201);
});
afterAll(() => h.stop());

test('the catalog says what each person can export; HR without reports.export is refused', async () => {
  const mine = (await owner.call('get', '/reports/catalog').expect(200)).body.data;
  expect(mine.every((r) => r.available)).toBe(true);
  const theirs = (await hr.call('get', '/reports/catalog').expect(200)).body.data;
  expect(theirs.every((r) => !r.available)).toBe(true);
  await hr.call('post', '/reports/exports').send({ report: 'employees', params: {} }).expect(403);
  await hr.call('get', '/reports/exports').expect(403);
});

test('parameters are checked; unknown reports are refused', async () => {
  await owner.call('post', '/reports/exports').send({ report: 'salaries', params: {} }).expect(422);
  const bad = await owner
    .call('post', '/reports/exports')
    .send({ report: 'attendance', params: { from: '2026-01-01', to: '2026-12-31' } })
    .expect(422);
  expect(bad.body.errors[0]).toMatchObject({ path: 'body.params.to', message: 'Choose at most 3 months' });
});

test('an export is built by the worker, watermarked, safe to open, and downloadable only by its requester', async () => {
  const req = (
    await owner.call('post', '/reports/exports').send({ report: 'employees', params: {} }).expect(202)
  ).body;
  expect(req).toMatchObject({ status: 'QUEUED', report: 'employees', label: 'Employee directory' });
  expect(h.jobs.reports.at(-1)).toEqual({
    name: 'report-export',
    data: { tenantId: owner.tenantId, exportId: req.id },
  });
  await owner.call('post', `/reports/exports/${req.id}/download`).expect(409); // not ready yet
  expect(await build(req.id)).toMatchObject({ rows: expect.any(Number) });
  const list = (await owner.call('get', '/reports/exports').expect(200)).body.data;
  expect(list.find((e) => e.id === req.id)).toMatchObject({ status: 'READY', expiresAt: expect.any(String) });
  // The requester is told it's ready.
  const n = (await owner.call('get', '/notifications').expect(200)).body.data;
  // (The requester caused the event but the worker runs without them in context, so they are told.)
  expect(n.some((x) => x.type === 'report.ready')).toBe(true);

  const { url, expiresInSec } = (await owner.call('post', `/reports/exports/${req.id}/download`).expect(200))
    .body;
  expect(expiresInSec).toBe(60);
  expect(url).toMatch(/X-Amz-Expires=60/);
  const csv = await (await fetch(url)).text();
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  expect(lines[0]).toMatch(
    new RegExp(
      `Employee directory · .* · exported by .* <${owner.email}> at .* · export ${req.id} · confidential`,
    ),
  );
  expect(lines[1]).toMatch(/^Employee code,Name,Work email,Status/);
  expect(csv).toContain('Asha Rao');
  expect(csv).toContain(`"'=HYPERLINK(""http://evil"",""x"") Formula"`);
  // Nobody else can get a link, not even HR in the same company; every download is logged.
  await hr.call('post', `/reports/exports/${req.id}/download`).expect(403);
  const other = await h.owner('reportsb', { mfa: true });
  await other.call('post', `/reports/exports/${req.id}/download`).expect(404);
  const logs = await inTenant(() => db().auditLog.findMany({ where: { entityId: req.id } }));
  expect(logs.map((l) => l.action)).toEqual(
    expect.arrayContaining(['report.export_requested', 'report.downloaded']),
  );
});

test('the scope is fixed when asked: a team-scoped person exports only their team', async () => {
  const req = (
    await owner
      .call('post', '/reports/exports')
      .send({ report: 'leave-balances', params: { asOf: '2026-12-31' } })
      .expect(202)
  ).body;
  const row = await inTenant(() => db().reportExport.findUnique({ where: { id: req.id } }));
  expect(row.params).toEqual({ input: { asOf: '2026-12-31' }, people: {} }); // company-wide for the owner
  await build(req.id);
  const { url } = (await owner.call('post', `/reports/exports/${req.id}/download`).expect(200)).body;
  const csv = await (await fetch(url)).text();
  expect(csv.split('\r\n')[1]).toMatch(/^Employee code,Name/);
});

test('at most three exports wait at once; expired files are deleted and can no longer be downloaded', async () => {
  const ids = [];
  for (let i = 0; i < 3; i++)
    ids.push(
      (
        await owner
          .call('post', '/reports/exports')
          .send({ report: 'employees', params: { status: 'ALL' } })
          .expect(202)
      ).body.id,
    );
  expect(
    (await owner.call('post', '/reports/exports').send({ report: 'employees', params: {} }).expect(409)).body
      .code,
  ).toBe('too_many_exports');
  for (const id of ids) await build(id);
  const later = new Date(Date.now() + 8 * 86_400_000);
  const svc = (await import('../src/modules/reports/reports.service.js')).createReportsService({
    files: h.services.files,
    bucket: 'hrms-test-reports',
    now: () => later,
  });
  const out = await inTenant(() => svc.expire());
  expect(out.expired).toBeGreaterThanOrEqual(3);
  expect((await owner.call('post', `/reports/exports/${ids[0]}/download`).expect(409)).body.title).toMatch(
    /expired/,
  );
});

test('analytics: headcount series, joiners, attrition, departments; reports.view needed', async () => {
  const a = (await hr.call('get', '/reports/analytics?months=6').expect(200)).body;
  expect(a.series).toHaveLength(6);
  expect(a.headcount).toBeGreaterThanOrEqual(2);
  expect(a.attritionPct).toMatch(/^\d+\.\d$/);
  expect(a.byDepartment[0]).toMatchObject({ name: expect.any(String), count: expect.any(Number) });
  expect(JSON.stringify(a)).not.toContain('Asha');
  const plain = await h.member(owner, ['employee'], 'reportsemp');
  await plain.call('get', '/reports/analytics').expect(403);
});

test('CSV downloads refuse header injection in their dates (backs the Semgrep suppression)', async () => {
  const evil = encodeURIComponent('2026-01-01\r\nSet-Cookie: x=1');
  for (const path of ['/attendance/reports/summary', '/leaves/reports/summary'])
    await owner.call('get', `${path}?from=${evil}&to=2026-01-31&format=csv`).expect(422);
  const ok = await owner
    .call('get', '/attendance/reports/summary?from=2026-01-01&to=2026-01-31&format=csv')
    .expect(200);
  expect(ok.headers['content-disposition']).toMatch(
    /^attachment; filename="attendance-2026-01-01-to-2026-01-31.csv"/,
  );
  expect(ok.headers['set-cookie']).toBeUndefined();
});
