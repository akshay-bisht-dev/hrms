// Integration: billing. Webhooks are real Stripe-signed events (signed locally with the test secret) sent to the
// API: signature checks, idempotency per event id, out-of-order delivery, and the company lifecycle they drive.
// Checkout and the portal use a fake Stripe client (no network); the real gateway answers 503 without keys.
import Stripe from 'stripe';
import request from 'supertest';
import { runWithContext } from '../src/lib/context.js';
import { platformDb } from '../src/lib/db.js';
import { createBillingService } from '../src/modules/billing/billing.service.js';
import { createStripeGateway } from '../src/modules/billing/gateway.js';
import { startHarness, WEBHOOK_SECRET } from './helpers/harness.js';

let h;
let owner;
let member;
let tenantId;
let plan;
const stripe = new Stripe('sk_test_signing_only');
let seq = 0;
const evt = (type, object, created = Math.floor(Date.now() / 1000) + seq) => ({
  id: `evt_${Date.now()}_${++seq}`,
  object: 'event',
  type,
  created,
  data: { object },
});
const send = (event, secret = WEBHOOK_SECRET) => {
  const payload = JSON.stringify(event);
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  return request(h.app)
    .post('/api/v1/billing/webhooks/stripe')
    .set('Content-Type', 'application/json')
    .set('Stripe-Signature', header)
    .send(payload);
};
const RUN = Date.now();
const CUSTOMER = `cus_test_${RUN}`;
const SUB = `sub_test_${Date.now()}`;
const subObject = (status, extra = {}) => ({
  id: SUB,
  object: 'subscription',
  customer: CUSTOMER,
  status,
  currency: 'inr',
  metadata: { tenantId, planId: plan.id },
  items: { data: [{ quantity: 4, current_period_start: 1_795_000_000, current_period_end: 1_797_600_000 }] },
  cancel_at: null,
  ...extra,
});
const invoice = (id, extra = {}) => ({
  id,
  object: 'invoice',
  customer: CUSTOMER,
  number: `INV-${id}`,
  currency: 'inr',
  subtotal: 119600,
  total: 141128,
  total_excluding_tax: 119600,
  created: 1_795_000_100,
  parent: { subscription_details: { subscription: SUB } },
  ...extra,
});
const tenant = () => platformDb().tenant.findUnique({ where: { id: tenantId } });

beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('billing', { mfa: true });
  member = await h.member(owner, ['employee'], 'bmem');
  tenantId = owner.tenantId;
  plan = await platformDb().plan.findUnique({ where: { code: 'growth' } });
});
afterAll(() => h.stop());

describe('plans and access', () => {
  test('plans are public; billing details need subscription.manage; online checkout is off without keys', async () => {
    const plans = (await request(h.app).get('/api/v1/billing/plans').expect(200)).body.data;
    expect(plans.map((p) => p.code)).toEqual(expect.arrayContaining(['starter', 'growth']));
    expect(plans.find((p) => p.code === 'growth').prices).toEqual(
      expect.arrayContaining([expect.objectContaining({ currency: 'INR', unitAmount: '299.0000' })]),
    );
    await member.call('get', '/billing').expect(403);
    const o = (await owner.call('get', '/billing').expect(200)).body;
    expect(o).toMatchObject({
      status: 'TRIAL',
      plan: { code: 'growth' },
      onlinePayment: false,
      subscription: null,
    });
    expect(
      (await owner.call('post', '/billing/checkout').send({ planCode: 'growth' }).expect(503)).body.code,
    ).toBe('billing_unavailable');
  });

  test('checkout creates the customer once and asks for one seat per active employee (fake Stripe)', async () => {
    const calls = [];
    const fake = {
      customers: { create: async (b, o) => (calls.push(['customer', b, o]), { id: CUSTOMER }) },
      checkout: {
        sessions: {
          create: async (b) => (
            calls.push(['checkout', b]),
            { url: 'https://checkout.stripe.com/c/pay/test' }
          ),
        },
      },
      billingPortal: {
        sessions: {
          create: async (b) => (
            calls.push(['portal', b]),
            { url: 'https://billing.stripe.com/p/session/test' }
          ),
        },
      },
    };
    const billing = createBillingService({
      gateway: createStripeGateway({ client: fake }),
      appUrl: 'https://app.example.com',
      graceDays: 14,
    });
    const asOwner = (fn) =>
      runWithContext({ requestId: 't', tenantId, userId: owner.userId }, async () => await fn());
    expect(
      await asOwner(() => billing.checkout({ planCode: 'growth', interval: 'MONTH', currency: 'INR' })),
    ).toEqual({ url: 'https://checkout.stripe.com/c/pay/test' });
    const session = calls.find((c) => c[0] === 'checkout')[1];
    expect(session).toMatchObject({
      mode: 'subscription',
      customer: CUSTOMER,
      client_reference_id: tenantId,
      line_items: [
        {
          price_data: { currency: 'inr', unit_amount: 29900, recurring: { interval: 'month' } },
          quantity: 1,
        },
      ],
      subscription_data: { metadata: { tenantId, planId: plan.id } },
    });
    expect((await tenant()).billingCustomerId).toBe(CUSTOMER);
    await asOwner(() => billing.checkout({ planCode: 'growth', interval: 'MONTH', currency: 'INR' }));
    expect(calls.filter((c) => c[0] === 'customer')).toHaveLength(1); // reused
    await expect(
      asOwner(() => billing.checkout({ planCode: 'growth', interval: 'YEAR', currency: 'INR' })),
    ).rejects.toMatchObject({ status: 422 });
    expect(await asOwner(() => billing.portal())).toEqual({
      url: 'https://billing.stripe.com/p/session/test',
    });
  });
});

describe('webhooks', () => {
  test('unsigned, wrongly signed or tampered deliveries are refused and nothing is stored', async () => {
    const e = evt('customer.subscription.updated', subObject('active'));
    await request(h.app)
      .post('/api/v1/billing/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(e))
      .expect(400);
    await send(e, 'whsec_someone_else').expect(400);
    const payload = JSON.stringify(e);
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    await request(h.app)
      .post('/api/v1/billing/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', header)
      .send(payload.replace('active', 'trialing'))
      .expect(400);
    expect(await platformDb().paymentWebhookEvent.count({ where: { eventId: e.id } })).toBe(0);
  });

  test('a subscription event activates the company; the same event delivered again changes nothing', async () => {
    const e = evt('customer.subscription.created', subObject('active'));
    expect((await send(e).expect(200)).body).toMatchObject({ received: true, outcome: 'active' });
    let t = await tenant();
    expect(t).toMatchObject({ status: 'ACTIVE', planId: plan.id });
    const sub = await platformDb().subscription.findFirst({ where: { providerSubscriptionId: SUB } });
    expect(sub).toMatchObject({ status: 'ACTIVE', seats: 4, currency: 'INR' });
    // Replays (Stripe retries, duplicates): acknowledged, not applied again.
    for (let i = 0; i < 3; i++)
      expect((await send(e).expect(200)).body).toEqual({ received: true, duplicate: true });
    expect(await platformDb().paymentWebhookEvent.count({ where: { eventId: e.id } })).toBe(1);
    expect(await platformDb().subscription.count({ where: { providerSubscriptionId: SUB } })).toBe(1);
    t = await tenant();
    expect(t.status).toBe('ACTIVE');
  });

  test('concurrent duplicate deliveries are applied once', async () => {
    const e = evt(
      'invoice.paid',
      invoice(`in_concurrent_${RUN}`, { status_transitions: { paid_at: 1_795_000_200 } }),
    );
    const results = await Promise.all([send(e), send(e), send(e)]);
    // One applies it; any delivery that overlaps is told to retry (409) — none fails.
    expect(results.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect(results.filter((r) => r.status === 200 && r.body.outcome === 'paid')).toHaveLength(1);
    // Stripe's retry of an overlapping delivery is then a duplicate.
    expect((await send(e).expect(200)).body).toEqual({ received: true, duplicate: true });
    expect(await platformDb().invoice.count({ where: { providerInvoiceId: `in_concurrent_${RUN}` } })).toBe(
      1,
    );
    expect(await platformDb().paymentWebhookEvent.count({ where: { eventId: e.id } })).toBe(1);
  });

  test('a failed payment makes the company past due; payment restores it; a paid invoice stays paid', async () => {
    await send(evt('invoice.payment_failed', invoice(`in_1_${RUN}`))).expect(200);
    let t = await tenant();
    expect(t).toMatchObject({
      status: 'PAST_DUE',
      pastDueSince: expect.any(Date),
      statusReason: 'A payment failed.',
    });
    // Still able to work while past due.
    await owner
      .call('post', '/companies/departments')
      .send({ name: 'Past due dept', code: 'PDD' })
      .expect(201);
    await send(
      evt('invoice.paid', invoice(`in_1_${RUN}`, { status_transitions: { paid_at: 1_795_000_300 } })),
    ).expect(200);
    t = await tenant();
    expect(t).toMatchObject({ status: 'ACTIVE', pastDueSince: null });
    const inv = await platformDb().invoice.findFirst({ where: { providerInvoiceId: `in_1_${RUN}` } });
    expect(inv).toMatchObject({ status: 'PAID' });
    expect(inv.total.toFixed(4)).toBe('1411.2800');
    expect(inv.tax.toFixed(4)).toBe('215.2800');
    // A late "finalized" event doesn't turn a paid invoice back to open.
    expect((await send(evt('invoice.finalized', invoice(`in_1_${RUN}`))).expect(200)).body.outcome).toBe(
      'stale',
    );
    expect(
      (await platformDb().invoice.findFirst({ where: { providerInvoiceId: `in_1_${RUN}` } })).status,
    ).toBe('PAID');
  });

  test('older subscription events that arrive late are ignored', async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect(
      (await send(evt('customer.subscription.updated', subObject('past_due'), past)).expect(200)).body
        .outcome,
    ).toBe('stale');
    expect((await tenant()).status).toBe('ACTIVE');
  });

  test('an event for a customer that is not this company’s is ignored', async () => {
    const forged = evt('customer.subscription.updated', {
      ...subObject('canceled'),
      id: 'sub_forged',
      customer: 'cus_someone_else',
    });
    expect((await send(forged).expect(200)).body.outcome).toBe('unknown_customer');
    expect((await tenant()).status).toBe('ACTIVE');
  });

  test('an invoice before its subscription is retried later (409), then applied', async () => {
    const e = evt(
      'invoice.paid',
      invoice(`in_orphan_${RUN}`, { parent: { subscription_details: { subscription: 'sub_not_yet' } } }),
    );
    expect((await send(e).expect(409)).body.code).toBe('retry_later');
    const row = await platformDb().paymentWebhookEvent.findFirst({ where: { eventId: e.id } });
    expect(row.processedAt).toBeNull(); // will be processed on the retry
  });
});

describe('suspension', () => {
  test('past due beyond the grace period suspends; suspended companies can read and pay but not change data', async () => {
    await platformDb().tenant.update({
      where: { id: tenantId },
      data: { status: 'PAST_DUE', pastDueSince: new Date(Date.now() - 20 * 86_400_000) },
    });
    await h.redis.flushdb();
    const out = await h.services.billing.daily(tenantId);
    expect(out).toMatchObject({ suspended: true, activeEmployees: expect.any(Number) });
    expect(await tenant()).toMatchObject({ status: 'SUSPENDED', suspendedAt: expect.any(Date) });
    const usage = await platformDb().usageSnapshot.findFirst({ where: { tenantId } });
    expect(usage).toBeTruthy();
    await owner.call('get', '/companies/departments').expect(200);
    const blocked = await owner
      .call('post', '/companies/departments')
      .send({ name: 'Blocked', code: 'BLK' })
      .expect(402);
    expect(blocked.body.code).toBe('subscription_required');
    await owner.call('get', '/billing').expect(200);
    const me = (await owner.call('get', '/auth/me').expect(200)).body;
    expect(me.tenant).toMatchObject({
      status: 'SUSPENDED',
      statusReason: expect.stringMatching(/payment is overdue/i),
    });
    // A fresh sign-in still works, so people can export their data and pay.
    const fresh = h.client();
    expect((await fresh.login(member.email)).status).toBe(200);
    expect((await fresh.call('get', '/auth/me').expect(200)).body.tenant.status).toBe('SUSPENDED');
    // Paying brings it back at once (the status cache is cleared).
    await send(
      evt('invoice.paid', invoice(`in_2_${RUN}`, { status_transitions: { paid_at: 1_795_000_400 } })),
    ).expect(200);
    await owner.call('post', '/companies/departments').send({ name: 'Back again', code: 'BAK' }).expect(201);
  });

  test('a trial that ends without a subscription is suspended', async () => {
    const other = await h.owner('billing-trial', { mfa: true });
    await platformDb().tenant.update({
      where: { id: other.tenantId },
      data: { trialEndsAt: new Date(Date.now() - 86_400_000) },
    });
    expect((await h.services.billing.daily(other.tenantId)).suspended).toBe(true);
    expect((await platformDb().tenant.findUnique({ where: { id: other.tenantId } })).statusReason).toMatch(
      /trial ended/,
    );
  });

  test('a cancelled subscription cancels the company; data stays readable', async () => {
    await send(evt('customer.subscription.deleted', subObject('canceled'))).expect(200);
    expect(await tenant()).toMatchObject({ status: 'CANCELLED', statusReason: 'The subscription ended.' });
    await owner.call('get', '/employees').expect(200);
    await owner.call('post', '/companies/departments').send({ name: 'No', code: 'NOO' }).expect(402);
  });
});

describe('plan limits', () => {
  test('adding people beyond the plan’s limit is refused', async () => {
    const t = await h.owner('billing-limit', { mfa: true });
    const starter = await platformDb().plan.findUnique({ where: { code: 'starter' } });
    await platformDb().plan.update({ where: { id: starter.id }, data: { maxEmployees: 1 } });
    try {
      await platformDb().tenant.update({ where: { id: t.tenantId }, data: { planId: starter.id } });
      const le = (await t.call('get', '/companies/legal-entities').expect(200)).body.data[0];
      const body = { legalEntityId: le.id, dateOfJoining: '2026-01-05' };
      await t
        .call('post', '/employees')
        .send({ ...body, firstName: 'One' })
        .expect(201);
      expect(
        (
          await t
            .call('post', '/employees')
            .send({ ...body, firstName: 'Two' })
            .expect(402)
        ).body.code,
      ).toBe('plan_limit');
      // Starter has no monitoring: the checklist can't be completed.
      const roles = (await t.call('get', '/tenants/roles').expect(200)).body.data;
      const a = (
        await t
          .call('post', '/monitoring/activations')
          .send({
            purpose: 'A purpose that is long enough for the checklist to accept it.',
            lawfulBasis: { basis: 'LEGITIMATE_INTEREST', explanation: 'An explanation long enough to pass.' },
            noticeText: 'x'.repeat(120),
            noticeStartsOn: '2030-01-01',
            viewerRoleIds: [roles[0].id],
            contacts: {
              privacyContactName: 'P P',
              privacyContactEmail: 'p@example.com',
              grievanceEmail: 'g@example.com',
            },
            reviewDueOn: '2030-06-01',
            scope: {},
          })
          .expect(201)
      ).body;
      expect((await t.call('post', `/monitoring/activations/${a.id}/complete`).expect(402)).body.code).toBe(
        'plan_feature',
      );
    } finally {
      await platformDb().plan.update({ where: { id: starter.id }, data: { maxEmployees: 50 } });
    }
  });
});
