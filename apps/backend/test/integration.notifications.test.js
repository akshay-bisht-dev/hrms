// Integration: notifications. In-app list and read state, email per preference (title and link only), company
// wording with checked placeholders, and nobody sees anyone else's notifications.
import request from 'supertest';
import { runWithContext } from '../src/lib/context.js';
import { db } from '../src/lib/db.js';
import { startHarness } from './helpers/harness.js';

let h;
let owner;
let member;
let other; // another company
const send = (event, actor = owner) =>
  runWithContext(
    { requestId: 't', tenantId: actor.tenantId, userId: actor.userId },
    async () => await h.services.notifications.send(event),
  );
const emailsTo = (c) => h.emails.filter((e) => e.to === c.email && e.template === 'notice');

beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('notif');
  member = await h.member(owner, ['employee'], 'notifm');
  other = await h.owner('notifb');
});
afterAll(() => h.stop());

test('an event reaches the person in the app and by email; the person who caused it is not told', async () => {
  const before = emailsTo(member).length;
  await send({
    type: 'leave.decided',
    toUsers: [member.userId, owner.userId],
    params: {
      decision: 'approved',
      leaveType: 'Annual leave',
      from: '2026-12-01',
      to: '2026-12-02',
      salary: '9999',
    },
  });
  const list = (await member.call('get', '/notifications').expect(200)).body.data;
  expect(list[0]).toMatchObject({
    type: 'leave.decided',
    title: 'Your leave was approved',
    body: 'Annual leave, 2026-12-01 to 2026-12-02.',
    link: '/leave',
    readAt: null,
  });
  expect((await owner.call('get', '/notifications').expect(200)).body.data).toEqual([]);
  const mails = emailsTo(member);
  expect(mails.length).toBe(before + 1);
  const mail = mails.at(-1);
  // Email: title, one line, link. No dates, leave type or unknown parameters.
  expect(mail.data).toEqual({
    title: 'Your leave was approved',
    text: 'There is an update on your leave request.',
    company: expect.any(String),
    url: expect.stringMatching(/\/leave$/),
  });
  expect(JSON.stringify(mail)).not.toMatch(/Annual leave|2026-12-01|9999/);
});

test('unread count, mark one read, mark all read; another person’s notification is not found', async () => {
  await send({
    type: 'payroll.payslip_ready',
    toUsers: [member.userId],
    params: { period: 'November 2026' },
  });
  const count = (await member.call('get', '/notifications/unread-count').expect(200)).body.count;
  expect(count).toBeGreaterThanOrEqual(2);
  const [first] = (await member.call('get', '/notifications?unread=true').expect(200)).body.data;
  await owner.call('post', `/notifications/${first.id}/read`).expect(404);
  await other.call('post', `/notifications/${first.id}/read`).expect(404);
  await member.call('post', `/notifications/${first.id}/read`).expect(200);
  expect((await member.call('get', '/notifications/unread-count').expect(200)).body.count).toBe(count - 1);
  await member.call('post', '/notifications/read-all').expect(200);
  expect((await member.call('get', '/notifications/unread-count').expect(200)).body.count).toBe(0);
  expect((await other.call('get', '/notifications').expect(200)).body.data).toEqual([]);
});

test('turning email off for a category keeps the in-app notification', async () => {
  const prefs = (await member.call('get', '/notifications/preferences').expect(200)).body.email;
  expect(prefs).toMatchObject({ requests: true, pay: true });
  await member
    .call('put', '/notifications/preferences')
    .send({ email: { requests: false } })
    .expect(200);
  await member
    .call('put', '/notifications/preferences')
    .send({ email: { nonsense: false } })
    .expect(422);
  const before = emailsTo(member).length;
  await send({
    type: 'wfh.decided',
    toUsers: [member.userId],
    params: { decision: 'approved', from: 'a', to: 'b' },
  });
  await send({ type: 'payroll.payslip_ready', toUsers: [member.userId], params: { period: 'Dec' } });
  expect(emailsTo(member).length).toBe(before + 1); // only the pay one
  const types = (await member.call('get', '/notifications?unread=true').expect(200)).body.data.map(
    (n) => n.type,
  );
  expect(types).toEqual(expect.arrayContaining(['wfh.decided', 'payroll.payslip_ready']));
  // Preferences belong to the person in this company only.
  const row = await runWithContext(
    { requestId: 't', tenantId: owner.tenantId },
    async () => await db().notificationPreference.findMany({ where: { userId: member.userId } }),
  );
  expect(row).toEqual([expect.objectContaining({ category: 'requests', email: false })]);
});

describe('company wording', () => {
  test('only allowed placeholders, plain text, no links; used for in-app title and email; reset', async () => {
    await member.call('get', '/notification-templates').expect(403);
    const list = (await owner.call('get', '/notification-templates').expect(200)).body.data;
    expect(list.find((t) => t.key === 'leave.decided')).toMatchObject({
      placeholders: ['decision', 'leaveType', 'from', 'to'],
      current: null,
    });
    const bad = await owner
      .call('put', '/notification-templates/leave.decided')
      .send({ title: 'Pay {{salary}}', email: 'Visit https://phish.example now' })
      .expect(422);
    expect(bad.body.errors.map((e) => e.message).join(' ')).toMatch(
      /Unknown placeholder \{\{salary\}\}.*web addresses/,
    );
    await owner
      .call('put', '/notification-templates/nope.type')
      .send({ title: 'x x x', email: 'y y y' })
      .expect(422);
    const preview = (
      await owner
        .call('post', '/notification-templates/leave.decided/preview')
        .send({ title: 'Leave {{decision}} ✅', email: 'Your {{leaveType}} request has news.' })
        .expect(200)
    ).body;
    expect(preview).toEqual({ title: 'Leave approved ✅', email: 'Your Annual leave request has news.' });
    await owner
      .call('put', '/notification-templates/leave.decided')
      .send({ title: 'Leave {{decision}} ✅', email: 'Your {{leaveType}} request has news.' })
      .expect(200);
    await member
      .call('put', '/notifications/preferences')
      .send({ email: { requests: true } })
      .expect(200);
    await send({
      type: 'leave.decided',
      toUsers: [member.userId],
      params: { decision: 'rejected', leaveType: 'Sick leave', from: '1', to: '2' },
    });
    expect((await member.call('get', '/notifications').expect(200)).body.data[0].title).toBe(
      'Leave rejected ✅',
    );
    expect(emailsTo(member).at(-1).data).toMatchObject({
      title: 'Leave rejected ✅',
      text: 'Your Sick leave request has news.',
    });
    // Another company still gets the default wording.
    const otherMember = await h.member(other, ['employee'], 'notifbm');
    await send(
      { type: 'leave.decided', toUsers: [otherMember.userId], params: { decision: 'approved' } },
      other,
    );
    expect((await otherMember.call('get', '/notifications').expect(200)).body.data[0].title).toBe(
      'Your leave was approved',
    );
    await owner.call('delete', '/notification-templates/leave.decided').expect(200);
    const after = (await owner.call('get', '/notification-templates').expect(200)).body.data;
    expect(after.find((t) => t.key === 'leave.decided').current).toBeNull();
  });
});

test('notifications need a sign-in', async () => {
  await request(h.app).get('/api/v1/notifications').expect(401);
});
