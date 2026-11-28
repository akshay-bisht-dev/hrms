// Integration: the heartbeat fast path (one database write per heartbeat, risk R8). The cached copy may never
// give a wrong answer: breaks, ends, disconnections and new sessions all fall back to the full path.
import { runWithContext } from '../src/lib/context.js';
import { db } from '../src/lib/db.js';
import { startHarness } from './helpers/harness.js';

let h;
let owner;
let worker;
let office;
let empId;
const hb = () => worker.call('post', '/work/sessions/current/heartbeat').send({});
const inTenant = (fn) => runWithContext({ requestId: 't', tenantId: owner.tenantId }, async () => await fn());
const cacheKeys = async () => (await h.redis.keys(`*hb*${empId}*`)).length;

beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('hbfast', { mfa: true });
  const le = (await owner.call('get', '/companies/legal-entities').expect(200)).body.data[0];
  const emp = (
    await owner
      .call('post', '/employees')
      .send({ firstName: 'Hana', legalEntityId: le.id, dateOfJoining: '2026-01-05' })
      .expect(201)
  ).body;
  empId = emp.id;
  worker = await h.member(owner, ['employee'], 'hbw');
  await owner
    .call('put', `/tenants/members/${worker.membershipId}/employee`)
    .send({ employeeId: emp.id })
    .expect(204);
  await worker.login(worker.email);
  office = (
    await owner.call('post', '/companies/work-locations').send({ name: 'Office', type: 'OFFICE' }).expect(201)
  ).body;
});
afterAll(() => h.stop());

test('repeated heartbeats use the copy, keep the database current, and store events no more often than before', async () => {
  const s = (await worker.call('post', '/work/sessions').send({ workLocationId: office.id }).expect(201)).body
    .active;
  const first = (await hb().expect(200)).body;
  expect(first).toMatchObject({ sessionId: s.id, status: 'ACTIVE', reconnected: false });
  expect(await cacheKeys()).toBe(1);
  for (let i = 0; i < 5; i++)
    expect((await hb().expect(200)).body).toMatchObject({ sessionId: s.id, status: 'ACTIVE' });
  const row = await inTenant(() => db().workSession.findUnique({ where: { id: s.id } }));
  expect(Date.now() - row.lastHeartbeatAt.getTime()).toBeLessThan(5000);
  const stored = await inTenant(() =>
    db().workSessionEvent.count({ where: { sessionId: s.id, type: 'HEARTBEAT' } }),
  );
  expect(stored).toBeLessThanOrEqual(1); // events only every half-timeout, as before
});

test('a break, a disconnection and the end of the session are never hidden by the copy', async () => {
  await worker.call('post', '/work/sessions/current/break/start').send({ type: 'REGULAR' }).expect(200);
  expect((await hb().expect(200)).body.status).toBe('ON_BREAK');
  await worker.call('post', '/work/sessions/current/break/end').send({}).expect(200);
  expect((await hb().expect(200)).body.status).toBe('ACTIVE');
  // The sweeper marks it disconnected (as after a long gap): the next heartbeat reconnects through the full path.
  const s = (await worker.call('get', '/work/me/status').expect(200)).body.active;
  await inTenant(() => db().workSession.update({ where: { id: s.id }, data: { status: 'DISCONNECTED' } }));
  expect((await hb().expect(200)).body).toMatchObject({ status: 'ACTIVE', reconnected: true });
  await worker.call('post', '/work/sessions/current/end').send({}).expect(200);
  expect((await hb().expect(409)).body.code).toBe('no_active_session');
  // A new session is picked up, not the old one.
  const next = (await worker.call('post', '/work/sessions').send({ workLocationId: office.id }).expect(201))
    .body.active;
  expect((await hb().expect(200)).body.sessionId).toBe(next.id);
});
