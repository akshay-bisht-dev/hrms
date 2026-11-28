// Integration: Super Admin (platform console). Separate sign-in (password + two-step code, always), a token that
// only works on /platform routes, role checks, no company data, and every action audited.
import request from 'supertest';
import { newId } from '@hrms/shared/ids';
import { platformDb } from '../src/lib/db.js';
import { base32Decode, hotp, totpStep } from '../src/modules/auth/totp.js';
import { PASSWORD, startHarness } from './helpers/harness.js';

let h;
let op; // platform operator (OWNER)
let support; // SUPPORT role
let company; // an ordinary company owner
let token;
let supportToken;
// Each sign-in needs a step the factor has not used yet: confirming MFA used the current one, so use the next.
const code = (c) => (c.mfaSecret ? hotp(base32Decode(c.mfaSecret), totpStep(Date.now()) + 1) : '000000');
const promote = (c, role) =>
  platformDb().platformAdmin.create({ data: { id: newId(), userId: c.userId, role } });
const api = (t) => ({
  get: (p) => request(h.app).get(`/api/v1/platform${p}`).set('Authorization', `Bearer ${t}`),
  post: (p) => request(h.app).post(`/api/v1/platform${p}`).set('Authorization', `Bearer ${t}`),
  put: (p) => request(h.app).put(`/api/v1/platform${p}`).set('Authorization', `Bearer ${t}`),
  patch: (p) => request(h.app).patch(`/api/v1/platform${p}`).set('Authorization', `Bearer ${t}`),
});
const login = (c, extra = {}) =>
  request(h.app)
    .post('/api/v1/platform/auth/login')
    .send({ email: c.email, password: PASSWORD, code: code(c), ...extra });

beforeAll(async () => {
  h = await startHarness();
  op = await h.owner('platop', { mfa: true });
  support = await h.owner('platsup', { mfa: true });
  company = await h.owner('platco');
  await promote(op, 'OWNER');
  await promote(support, 'SUPPORT');
  token = (await login(op).expect(200)).body.accessToken;
  supportToken = (await login(support).expect(200)).body.accessToken;
});
afterAll(() => h.stop());

describe('sign-in', () => {
  test('needs a platform admin, the password and an unused two-step code', async () => {
    await login(company).expect(401); // not an operator (and no MFA): the same generic answer
    await request(h.app)
      .post('/api/v1/platform/auth/login')
      .send({ email: op.email, password: 'wrong-password-123', code: '000000' })
      .expect(401);
    await request(h.app)
      .post('/api/v1/platform/auth/login')
      .send({ email: op.email, password: PASSWORD, code: '000000' })
      .expect(401);
    const noMfa = await h.owner('platnomfa');
    await promote(noMfa, 'SUPPORT');
    const r = await request(h.app)
      .post('/api/v1/platform/auth/login')
      .send({ email: noMfa.email, password: PASSWORD, code: '123456' })
      .expect(403);
    expect(r.body.code).toBe('mfa_required');
    const audits = await platformDb().auditLog.findMany({
      where: { actorUserId: op.userId, action: 'platform.login' },
    });
    expect(audits.length).toBeGreaterThan(0);
  });

  test('tokens do not cross: web tokens fail on /platform and platform tokens fail on company routes', async () => {
    await api(company.token).get('/me').expect(401);
    await request(h.app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(401);
    await request(h.app).get('/api/v1/employees').set('Authorization', `Bearer ${token}`).expect(401);
    await api('').get('/tenants').expect(401);
    expect((await api(token).get('/me').expect(200)).body.role).toBe('OWNER');
  });

  test('removing the operator ends their token at once', async () => {
    const temp = await h.owner('plattemp', { mfa: true });
    await promote(temp, 'SECURITY');
    const t = (await login(temp).expect(200)).body.accessToken;
    await api(t).get('/audit').expect(200);
    await platformDb().platformAdmin.delete({ where: { userId: temp.userId } });
    await api(t).get('/audit').expect(401);
  });
});

describe('companies', () => {
  test('lists companies with billing metadata only', async () => {
    const list = (
      await api(token)
        .get(`/tenants?q=${encodeURIComponent('Co platco')}`)
        .expect(200)
    ).body;
    const row = list.data.find((t) => t.id === company.tenantId);
    expect(row).toMatchObject({ status: 'TRIAL', plan: expect.any(Object) });
    const detail = (await api(token).get(`/tenants/${company.tenantId}`).expect(200)).body;
    expect(Object.keys(detail)).toEqual(
      expect.arrayContaining(['members', 'usage', 'subscriptions', 'invoices', 'actions']),
    );
    // No company data in the payload.
    expect(JSON.stringify(detail)).not.toMatch(/salary|employeeCode|screenshot|passwordHash|email/i);
    await api(token).get(`/tenants/${newId()}`).expect(404);
  });

  test('suspend → company is read-only → reactivate with a trial, audited with the operator', async () => {
    const forbidden = await api(supportToken)
      .post(`/tenants/${company.tenantId}/suspend`)
      .send({ reason: 'Fraud check' });
    expect(forbidden.status).toBe(403); // SUPPORT cannot suspend
    await api(token).post(`/tenants/${company.tenantId}/suspend`).send({ reason: 'Fraud check' }).expect(200);
    await api(token).post(`/tenants/${company.tenantId}/suspend`).send({ reason: 'Fraud check' }).expect(409);
    const blocked = await company.call('post', '/companies/departments').send({ name: 'Ops', code: 'OPS' });
    expect(blocked.status).toBe(402);
    await company.call('get', '/auth/me').expect(200);
    const back = (
      await api(token)
        .post(`/tenants/${company.tenantId}/reactivate`)
        .send({ reason: 'Cleared', trialDays: 5 })
        .expect(200)
    ).body;
    expect(back.status).toBe('TRIAL');
    await company.call('post', '/companies/departments').send({ name: 'Ops', code: 'OPS' }).expect(201);
    const ext = (
      await api(supportToken)
        .post(`/tenants/${company.tenantId}/extend-trial`)
        .send({ reason: 'Sales call', days: 10 })
        .expect(200)
    ).body;
    expect(new Date(ext.trialEndsAt).getTime()).toBeGreaterThan(Date.now() + 14 * 86_400_000);
    const actions = await platformDb().auditLog.findMany({
      where: { tenantId: company.tenantId, actorType: 'PLATFORM_ADMIN' },
      orderBy: { createdAt: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'platform.tenant_suspended',
        'platform.tenant_reactivated',
        'platform.trial_extended',
      ]),
    );
    expect(actions.every((a) => [op.userId, support.userId].includes(a.actorUserId))).toBe(true);
    // Each change is recorded once, with the operator's reason.
    const suspended = actions.filter((a) => a.action === 'platform.tenant_suspended');
    expect(suspended).toHaveLength(1);
    expect(suspended[0].changes).toMatchObject({ from: 'TRIAL', to: 'SUSPENDED', reason: 'Fraud check' });
  });
});

describe('plans', () => {
  test('owner creates a plan and sets a price; support can only read; amounts stay decimal strings', async () => {
    const code = `p-${Date.now()}`;
    // Private, so test plans never show up on companies' billing pages.
    const body = {
      code,
      name: 'Test plan',
      isPublic: false,
      features: { modules: ['core'], monitoringAddon: false },
    };
    await api(supportToken).post('/plans').send(body).expect(403);
    const { id } = (await api(token).post('/plans').send(body).expect(201)).body;
    await api(token).post('/plans').send(body).expect(409);
    await api(token)
      .put(`/plans/${id}/prices`)
      .send({ currency: 'INR', interval: 'MONTH', unitAmount: '149.50' })
      .expect(200);
    await api(token)
      .put(`/plans/${id}/prices`)
      .send({ currency: 'XXZ', interval: 'MONTH', unitAmount: '1' })
      .expect(422);
    await api(token)
      .put(`/plans/${id}/prices`)
      .send({ currency: 'INR', interval: 'MONTH', unitAmount: 1.5 })
      .expect(422);
    await api(token).patch(`/plans/${id}`).send({ name: 'Renamed' }).expect(200);
    const plans = (await api(supportToken).get('/plans').expect(200)).body.data;
    const p = plans.find((x) => x.id === id);
    expect(p).toMatchObject({
      name: 'Renamed',
      isPublic: false,
      prices: [expect.objectContaining({ unitAmount: '149.5000' })],
    });
    // The patch did not reset untouched fields to defaults.
    expect(p.features).toEqual({ modules: ['core'], monitoringAddon: false });
  });

  test('webhook events and the platform audit need the right role', async () => {
    await api(supportToken).get('/webhook-events').expect(403);
    await api(token).get('/webhook-events').expect(200);
    await api(supportToken).get('/audit').expect(403);
    const audit = (await api(token).get('/audit').expect(200)).body.data;
    expect(audit.some((a) => a.action === 'platform.plan_created')).toBe(true);
  });
});
