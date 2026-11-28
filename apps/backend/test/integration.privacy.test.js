// Integration: data-subject (privacy) requests. Self-service and recorded requests, regimes and due dates,
// handler permission and scope, nobody handles their own request, the access export (JSON, no internal keys),
// and erasure of a person who has left (legal holds kept).
import { runWithContext } from '../src/lib/context.js';
import { db } from '../src/lib/db.js';
import { startHarness } from './helpers/harness.js';

let h;
let owner;
let member;
let hr;
let legalEntityId;
const RUN = Date.now();
const inTenant = (fn) => runWithContext({ requestId: 't', tenantId: owner.tenantId }, async () => await fn());
const employee = async (first) =>
  (
    await owner
      .call('post', '/employees')
      .send({
        firstName: first,
        lastName: 'Subject',
        legalEntityId,
        dateOfJoining: '2025-01-06',
        workEmail: `${first.toLowerCase()}-${RUN}@example.com`,
      })
      .expect(201)
  ).body;

beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('privacy', { mfa: true });
  member = await h.member(owner, ['employee'], 'privm');
  hr = await h.member(owner, ['hr_manager'], 'privhr');
  legalEntityId = (await owner.call('get', '/companies/legal-entities').expect(200)).body.data[0].id;
});
afterAll(() => h.stop());

test('a person asks for their data; the deadline follows the regime; handlers are told', async () => {
  const regimes = (await member.call('get', '/privacy/regimes').expect(200)).body;
  expect(regimes).toMatchObject({
    legallyReviewed: false,
    regimes: { DPDP: { days: 30 }, GDPR: { days: 30 } },
  });
  const r = (
    await member
      .call('post', '/privacy/requests/me')
      .send({ type: 'ACCESS', details: 'Everything please' })
      .expect(201)
  ).body;
  expect(r).toMatchObject({
    type: 'ACCESS',
    regime: 'DPDP',
    status: 'RECEIVED',
    selfService: true,
    overdue: false,
  });
  const days = (Date.parse(r.dueAt) - Date.parse(r.createdAt)) / 86_400_000;
  expect(Math.round(days)).toBe(30);
  expect((await member.call('get', '/privacy/requests/me').expect(200)).body.data.map((x) => x.id)).toContain(
    r.id,
  );
  await member.call('get', `/privacy/requests/${r.id}`).expect(200);
  // Only handlers list requests; HR without the permission can't.
  await member.call('get', '/privacy/requests').expect(403);
  await hr.call('get', '/privacy/requests').expect(403);
  await hr.call('get', `/privacy/requests/${r.id}`).expect(404);
  expect((await owner.call('get', '/privacy/requests').expect(200)).body.data.map((x) => x.id)).toContain(
    r.id,
  );
  const n = (await owner.call('get', '/notifications').expect(200)).body.data;
  expect(n[0]).toMatchObject({ type: 'privacy.request_received', title: 'New privacy request: access' });
  // Not linked to an employee record yet: no export can be built.
  await owner.call('post', `/privacy/requests/${r.id}/start`).expect(200);
  expect((await owner.call('post', `/privacy/requests/${r.id}/export`).expect(409)).body.code).toBe(
    'no_employee',
  );
  // Closing an access request as fulfilled needs an export; refusing it needs a reason the person sees.
  await owner
    .call('post', `/privacy/requests/${r.id}/close`)
    .send({ outcome: 'FULFILLED', note: 'Sent to you' })
    .expect(409);
  await owner
    .call('post', `/privacy/requests/${r.id}/close`)
    .send({ outcome: 'REFUSED', note: 'We could not match this account to an employee record.' })
    .expect(200);
  const mine = (await member.call('get', `/privacy/requests/${r.id}`).expect(200)).body;
  expect(mine).toMatchObject({
    status: 'REJECTED',
    outcome: 'REFUSED',
    decisionNote: expect.stringMatching(/could not match/),
  });
  expect((await member.call('get', '/notifications').expect(200)).body.data[0]).toMatchObject({
    type: 'privacy.request_closed',
    title: 'Your access request was refused',
  });
});

test('access export: machine-readable JSON with the person’s data and no internal keys; the person downloads it', async () => {
  const e = await employee('Kiran');
  await owner
    .call('put', `/tenants/members/${member.membershipId}/employee`)
    .send({ employeeId: e.id })
    .expect(204);
  await member.login(member.email);
  const r = (await member.call('post', '/privacy/requests/me').send({ type: 'PORTABILITY' }).expect(201))
    .body;
  expect(r.employeeId).toBe(e.id);
  // Handlers see requests linked to an employee too (regression: the list missed them).
  expect((await owner.call('get', '/privacy/requests').expect(200)).body.data.map((x) => x.id)).toContain(
    r.id,
  );
  // The person can't handle their own request even if they could otherwise.
  await owner.call('post', `/privacy/requests/${r.id}/export`).expect(409); // not started
  await owner.call('post', `/privacy/requests/${r.id}/start`).expect(200);
  const built = (await owner.call('post', `/privacy/requests/${r.id}/export`).expect(200)).body;
  expect(built).toMatchObject({ hasExport: true, bytes: expect.any(Number) });
  const { url } = (await member.call('post', `/privacy/requests/${r.id}/export/download`).expect(200)).body;
  expect(url).toMatch(/X-Amz-Expires=60/);
  const data = await (await fetch(url)).json();
  expect(data.profile).toMatchObject({ firstName: 'Kiran', lastName: 'Subject', nationalIdOnFile: false });
  expect(Object.keys(data)).toEqual(
    expect.arrayContaining([
      'employmentHistory',
      'attendance',
      'leaveRequests',
      'workSessions',
      'payslips',
      'screenshots',
      'privacyRequests',
    ]),
  );
  const text = JSON.stringify(data);
  expect(text).not.toMatch(/"tenantId"|Enc"|"s3Key"|"sha256"|Index"/);
  // Another person can't download it.
  await hr.call('post', `/privacy/requests/${r.id}/export/download`).expect(404);
  await owner
    .call('post', `/privacy/requests/${r.id}/close`)
    .send({ outcome: 'FULFILLED', note: 'Your data is ready to download.' })
    .expect(200);
});

test('one person can have at most three open requests (each one alerts the handlers)', async () => {
  const p = await h.member(owner, ['employee'], 'privspam');
  for (let i = 0; i < 3; i++)
    await p.call('post', '/privacy/requests/me').send({ type: 'GRIEVANCE' }).expect(201);
  expect(
    (await p.call('post', '/privacy/requests/me').send({ type: 'GRIEVANCE' }).expect(409)).body.code,
  ).toBe('too_many_open');
});

test('nobody handles their own request', async () => {
  const self = (await owner.call('post', '/privacy/requests/me').send({ type: 'OBJECTION' }).expect(201))
    .body;
  expect((await owner.call('post', `/privacy/requests/${self.id}/start`).expect(403)).body.code).toBe(
    'own_request',
  );
  expect((await owner.call('get', '/privacy/requests').expect(200)).body.data.map((x) => x.id)).not.toContain(
    self.id,
  );
});

test('erasure: refused while employed; after exit, profile, contacts, bank details and documents go, payroll holds stay', async () => {
  const e = await employee('Meera');
  await inTenant(async () => {
    await db().emergencyContact.create({
      data: {
        id: crypto.randomUUID(),
        employeeId: e.id,
        name: 'Sam',
        relationship: 'Sibling',
        phone: '+911234567890',
      },
    });
    for (const category of ['ID_PROOF', 'TAX'])
      await db().employeeDocument.create({
        data: {
          id: crypto.randomUUID(),
          employeeId: e.id,
          category,
          fileName: `${category}.pdf`,
          s3Key: `tenant/x/${category}-${RUN}.pdf`,
          mimeType: 'application/pdf',
          sizeBytes: 10,
        },
      });
  });
  const r = (
    await owner
      .call('post', '/privacy/requests')
      .send({
        type: 'ERASURE',
        employeeId: e.id,
        requesterEmail: 'meera@example.com',
        receivedOn: '2026-11-20',
        details: 'Letter',
      })
      .expect(201)
  ).body;
  expect(Date.parse(r.dueAt)).toBe(Date.parse('2026-11-20T00:00:00Z') + 30 * 86_400_000);
  await owner.call('post', `/privacy/requests/${r.id}/start`).expect(200);
  const plan = (await owner.call('get', `/privacy/requests/${r.id}/erasure-plan`).expect(200)).body;
  expect(plan).toMatchObject({
    allowed: false,
    removes: { emergencyContacts: 1, documents: 1 },
    keeps: { documents: 1 },
  });
  expect((await owner.call('post', `/privacy/requests/${r.id}/erase`).expect(409)).body.code).toBe(
    'still_employed',
  );
  await owner
    .call('post', `/employees/${e.id}/status`)
    .send({ status: 'EXITED', effectiveDate: '2026-11-25', reason: 'Resigned' })
    .expect(200);
  // An earlier copy of Meera's data exists (from an access request); erasure removes it too.
  const access = (
    await owner
      .call('post', '/privacy/requests')
      .send({ type: 'ACCESS', employeeId: e.id, requesterEmail: 'meera@example.com' })
      .expect(201)
  ).body;
  await owner.call('post', `/privacy/requests/${access.id}/start`).expect(200);
  await owner.call('post', `/privacy/requests/${access.id}/export`).expect(200);
  const out = (await owner.call('post', `/privacy/requests/${r.id}/erase`).expect(200)).body;
  expect(out).toMatchObject({ erased: true, documents: 1 });
  const after = await inTenant(async () => ({
    emp: await db().employee.findUnique({ where: { id: e.id } }),
    contacts: await db().emergencyContact.count({ where: { employeeId: e.id } }),
    docs: await db().employeeDocument.findMany({ where: { employeeId: e.id } }),
    audit: await db().auditLog.findFirst({ where: { action: 'privacy.erased', entityId: e.id } }),
  }));
  expect(after.emp).toMatchObject({
    firstName: 'Former employee',
    lastName: e.employeeCode,
    workEmail: null,
    phone: null,
    dateOfBirth: null,
  });
  expect(after.contacts).toBe(0);
  expect(after.docs.find((d) => d.category === 'TAX').deletedAt).toBeNull(); // legal hold
  expect(after.docs.find((d) => d.category === 'ID_PROOF')).toMatchObject({
    deletedAt: expect.any(Date),
    fileName: 'erased',
  });
  expect(after.audit).toBeTruthy();
  expect(after.audit.changes).toMatchObject({ copies: 1 });
  expect(
    (await owner.call('post', `/privacy/requests/${access.id}/export/download`).expect(409)).body.code,
  ).toBe('not_ready');
  await owner
    .call('post', `/privacy/requests/${r.id}/close`)
    .send({
      outcome: 'PARTIALLY_FULFILLED',
      note: 'Erased; payroll and tax records are kept as the law requires.',
    })
    .expect(200);
  await owner
    .call('post', `/privacy/requests/${r.id}/close`)
    .send({ outcome: 'FULFILLED', note: 'again!' })
    .expect(409);
});

test('another company sees nothing', async () => {
  const other = await h.owner('privacyb', { mfa: true });
  expect((await other.call('get', '/privacy/requests').expect(200)).body.data).toEqual([]);
});
