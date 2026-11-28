// @ts-check
/**
 * Billing (Sprint 11): plans and prices, checkout and the customer portal (Stripe-hosted), subscriptions and
 * invoices from signed webhooks, daily usage metering and seat sync, plan limits, and the trial / past-due /
 * suspended lifecycle (lifecycle.js).
 *
 * Webhooks are idempotent: every provider event is stored once (unique provider + event id) and marked processed
 * only after it was applied, so a retried or duplicated delivery changes nothing, and a delivery that failed
 * half-way is applied again. Subscription events older than the newest one applied are ignored (out-of-order
 * delivery). Webhooks never trust ids from the body alone: the subscription's company must match the stored customer.
 */
import { newId } from '@hrms/shared/ids';
import { audit } from '../../lib/audit.js';
import { currentContext, runWithContext } from '../../lib/context.js';
import { db, platformDb } from '../../lib/db.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { tenantKey } from '../../lib/redis.js';
import { fromMinor } from './gateway.js';
import { subscriptionStatus, sweepDecision, tenantStatusFor } from './lifecycle.js';

const ctx = () => /** @type {any} */ (currentContext());
const ACTIVE_EMPLOYEE = { deletedAt: null, status: { not: 'EXITED' } };
export const TENANT_STATUS_KEY = (/** @type {string} */ tid) => tenantKey(tid, 'status');

/** @param {any} p */
const planDto = (p) => ({
  id: p.id,
  code: p.code,
  name: p.name,
  maxEmployees: p.maxEmployees,
  screenshotRetentionMaxDays: p.screenshotRetentionMaxDays,
  features: p.features,
  prices: (p.planPrices ?? []).map((/** @type {any} */ x) => ({
    currency: x.currency,
    interval: x.interval,
    unitAmount: x.unitAmount.toFixed(4),
  })),
});

/**
 * @param {{ gateway: import('./gateway.js').Gateway, redis?: any, appUrl: string, graceDays: number, now?: () => Date }} deps
 */
export function createBillingService({ gateway, redis, appUrl, graceDays, now = () => new Date() }) {
  /** Status changes take effect at once for the access check (it caches for 30 seconds). @param {string} tenantId */
  const forgetStatus = async (tenantId) => {
    if (redis) await redis.del(TENANT_STATUS_KEY(tenantId));
  };

  /**
   * Changes a company's status with a reason, and records it once (by the system, or by the platform operator
   * given in `who`, with their note).
   * @param {any} client @param {string} tenantId @param {string} status @param {string | null} reason @param {string} action
   * @param {{ actorType?: 'PLATFORM_ADMIN', actorUserId?: string, note?: string }} [who]
   */
  async function setTenantStatus(client, tenantId, status, reason, action, who = {}) {
    const t = now();
    const current = await client.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, pastDueSince: true },
    });
    if (!current || current.status === status) return false;
    await client.tenant.update({
      where: { id: tenantId },
      data: {
        status,
        statusReason: reason,
        suspendedAt: status === 'SUSPENDED' ? t : null,
        pastDueSince: status === 'PAST_DUE' ? (current.pastDueSince ?? t) : null,
      },
    });
    await audit(client, {
      tenantId,
      actorType: who.actorType ?? 'SYSTEM',
      ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}),
      action,
      entityType: 'Tenant',
      entityId: tenantId,
      changes: { from: current.status, to: status, reason: who.note ?? reason },
    });
    await forgetStatus(tenantId);
    return true;
  }

  /** Applies one verified provider event. Runs without a request user; every write names its company. @param {any} event */
  async function apply(event) {
    const o = event.data?.object ?? {};
    const created = new Date((event.created ?? 0) * 1000);
    switch (event.type) {
      case 'checkout.session.completed': {
        const tenantId = o.client_reference_id ?? o.metadata?.tenantId;
        if (!tenantId || !o.customer) return 'ignored';
        const t = await platformDb().tenant.findUnique({
          where: { id: tenantId },
          select: { billingCustomerId: true },
        });
        if (!t) return 'unknown_tenant';
        if (t.billingCustomerId && t.billingCustomerId !== o.customer) return 'customer_mismatch';
        if (!t.billingCustomerId)
          await platformDb().tenant.update({
            where: { id: tenantId },
            data: { billingCustomerId: o.customer },
          });
        return 'linked';
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const tenant = await platformDb().tenant.findFirst({ where: { billingCustomerId: o.customer } });
        const tenantId = tenant?.id;
        // The company must be the one that owns this customer; a forged or misdirected id is ignored.
        if (!tenantId || (o.metadata?.tenantId && o.metadata.tenantId !== tenantId))
          return 'unknown_customer';
        const planId = o.metadata?.planId ?? tenant.planId;
        const plan = planId ? await platformDb().plan.findUnique({ where: { id: planId } }) : null;
        if (!plan) return 'unknown_plan';
        const existing = await platformDb().subscription.findUnique({
          where: { provider_providerSubscriptionId: { provider: 'STRIPE', providerSubscriptionId: o.id } },
        });
        if (existing?.providerUpdatedAt && existing.providerUpdatedAt > created) return 'stale';
        const status =
          event.type === 'customer.subscription.deleted' ? 'CANCELLED' : subscriptionStatus(o.status);
        const item = o.items?.data?.[0] ?? {};
        const start = item.current_period_start ?? o.current_period_start ?? o.start_date ?? event.created;
        const end = item.current_period_end ?? o.current_period_end ?? start;
        const data = {
          planId: plan.id,
          status,
          currency: String(o.currency ?? 'usd').toUpperCase(),
          seats: Math.max(1, item.quantity ?? 1),
          currentPeriodStart: new Date(start * 1000),
          currentPeriodEnd: new Date(Math.max(start, end) * 1000),
          cancelAt: o.cancel_at ? new Date(o.cancel_at * 1000) : null,
          providerUpdatedAt: created,
        };
        await platformDb().$transaction(async (/** @type {any} */ tx) => {
          if (existing) await tx.subscription.update({ where: { id: existing.id }, data });
          else
            await tx.subscription.create({
              data: {
                id: newId(),
                tenantId,
                provider: 'STRIPE',
                providerSubscriptionId: o.id,
                addons: {},
                ...data,
              },
            });
          if (status === 'ACTIVE' || status === 'TRIALING')
            await tx.tenant.update({ where: { id: tenantId }, data: { planId: plan.id } });
          const next = tenantStatusFor(tenant.status, status);
          if (next)
            await setTenantStatus(
              tx,
              tenantId,
              next,
              next === 'CANCELLED'
                ? 'The subscription ended.'
                : next === 'PAST_DUE'
                  ? 'A payment failed.'
                  : null,
              `billing.tenant_${next.toLowerCase()}`,
            );
        });
        return status.toLowerCase();
      }
      case 'invoice.finalized':
      case 'invoice.paid':
      case 'invoice.payment_failed':
      case 'invoice.voided':
      case 'invoice.marked_uncollectible': {
        const subId = o.subscription ?? o.parent?.subscription_details?.subscription;
        if (!subId) return 'ignored';
        const sub = await platformDb().subscription.findUnique({
          where: { provider_providerSubscriptionId: { provider: 'STRIPE', providerSubscriptionId: subId } },
        });
        if (!sub) return 'unknown_subscription'; // the subscription event comes first; Stripe retries this one
        const tenant = await platformDb().tenant.findUnique({ where: { id: sub.tenantId } });
        if (!tenant || tenant.billingCustomerId !== o.customer) return 'customer_mismatch';
        const currency = String(o.currency).toUpperCase();
        const status = {
          'invoice.finalized': 'OPEN',
          'invoice.paid': 'PAID',
          'invoice.payment_failed': 'OPEN',
          'invoice.voided': 'VOID',
          'invoice.marked_uncollectible': 'UNCOLLECTIBLE',
        }[/** @type {string} */ (event.type)];
        const subtotal = fromMinor(o.subtotal ?? 0, currency);
        const total = fromMinor(o.total ?? 0, currency);
        const tax = fromMinor(
          Math.max(0, (o.total ?? 0) - (o.total_excluding_tax ?? o.subtotal ?? 0)),
          currency,
        );
        const data = {
          status,
          currency,
          subtotal,
          tax,
          total,
          issuedAt: new Date((o.created ?? event.created) * 1000),
          dueAt: o.due_date ? new Date(o.due_date * 1000) : null,
          paidAt:
            event.type === 'invoice.paid'
              ? new Date((o.status_transitions?.paid_at ?? event.created) * 1000)
              : null,
        };
        const existing = await platformDb().invoice.findFirst({
          where: { tenantId: sub.tenantId, providerInvoiceId: o.id },
        });
        // A paid invoice stays paid, whatever order the events arrive in.
        if (existing?.status === 'PAID' && status !== 'PAID') return 'stale';
        await platformDb().$transaction(async (/** @type {any} */ tx) => {
          if (existing) await tx.invoice.update({ where: { id: existing.id }, data });
          else
            await tx.invoice.create({
              data: {
                id: newId(),
                tenantId: sub.tenantId,
                subscriptionId: sub.id,
                number: String(o.number ?? o.id).slice(0, 40),
                providerInvoiceId: o.id,
                ...data,
              },
            });
          if (event.type === 'invoice.paid' && ['PAST_DUE', 'SUSPENDED'].includes(tenant.status))
            await setTenantStatus(tx, tenant.id, 'ACTIVE', null, 'billing.tenant_active');
          if (event.type === 'invoice.payment_failed' && ['ACTIVE', 'TRIAL'].includes(tenant.status))
            await setTenantStatus(tx, tenant.id, 'PAST_DUE', 'A payment failed.', 'billing.tenant_past_due');
        });
        return status.toLowerCase();
      }
      default:
        return 'ignored';
    }
  }

  const service = {
    setTenantStatus,
    forgetStatus,

    /** The company's plan, status, subscription, invoices, usage and the plans it can choose. */
    async overview() {
      const tid = ctx().tenantId;
      const [tenant, subscription, invoices, usage, plans, activeEmployees] = await Promise.all([
        platformDb().tenant.findUnique({
          where: { id: tid },
          include: { plan: { include: { planPrices: true } } },
        }),
        db().subscription.findFirst({
          where: { status: { not: 'CANCELLED' } },
          orderBy: { createdAt: 'desc' },
        }),
        db().invoice.findMany({ orderBy: { issuedAt: 'desc' }, take: 24 }),
        db().usageSnapshot.findFirst({ orderBy: { periodDate: 'desc' } }),
        platformDb().plan.findMany({
          where: { isPublic: true },
          include: { planPrices: true },
          orderBy: { code: 'asc' },
        }),
        db().employee.count({ where: ACTIVE_EMPLOYEE }),
      ]);
      if (!tenant) throw new NotFoundError();
      return {
        status: tenant.status,
        statusReason: tenant.statusReason,
        trialEndsAt: tenant.trialEndsAt,
        pastDueSince: tenant.pastDueSince,
        graceEndsAt: tenant.pastDueSince
          ? new Date(tenant.pastDueSince.getTime() + graceDays * 86_400_000)
          : null,
        currency: tenant.defaultCurrency,
        plan: tenant.plan ? planDto(tenant.plan) : null,
        activeEmployees,
        subscription: subscription && {
          id: subscription.id,
          status: subscription.status,
          seats: subscription.seats,
          currency: subscription.currency,
          currentPeriodEnd: subscription.currentPeriodEnd,
          cancelAt: subscription.cancelAt,
        },
        invoices: invoices.map((i) => ({
          id: i.id,
          number: i.number,
          status: i.status,
          currency: i.currency,
          total: i.total.toFixed(4),
          tax: i.tax.toFixed(4),
          issuedAt: i.issuedAt,
          paidAt: i.paidAt,
        })),
        usage: usage && {
          date: usage.periodDate,
          activeEmployees: usage.activeEmployees,
          monitoredEmployees: usage.monitoredEmployees,
          storageBytes: Number(usage.storageBytes),
        },
        plans: plans.map(planDto),
        onlinePayment: gateway.configured,
      };
    },

    /** A hosted checkout page for a plan; seats = active employees (at least 1). @param {{ planCode: string, interval: 'MONTH' | 'YEAR', currency?: string }} b */
    async checkout(b) {
      const tid = ctx().tenantId;
      const tenant = await platformDb().tenant.findUnique({ where: { id: tid } });
      if (!tenant) throw new NotFoundError();
      if (
        tenant.status === 'ACTIVE' &&
        (await db().subscription.count({ where: { status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] } } }))
      )
        throw new ConflictError(
          'already_subscribed',
          'You already have a subscription. Use “Manage billing” to change it.',
        );
      const plan = await platformDb().plan.findUnique({
        where: { code: b.planCode },
        include: { planPrices: true },
      });
      if (!plan || !plan.isPublic)
        throw new ValidationError([{ path: 'body.planCode', message: 'Choose one of the plans' }]);
      const currency = (b.currency ?? tenant.defaultCurrency).toUpperCase();
      const price = plan.planPrices.find((p) => p.currency === currency && p.interval === b.interval);
      if (!price)
        throw new ValidationError([
          {
            path: 'body.currency',
            message: `This plan has no ${b.interval === 'YEAR' ? 'yearly' : 'monthly'} price in ${currency}`,
          },
        ]);
      const seats = Math.max(1, await db().employee.count({ where: ACTIVE_EMPLOYEE }));
      if (plan.maxEmployees && seats > plan.maxEmployees)
        throw new ConflictError(
          'plan_too_small',
          `This plan covers up to ${plan.maxEmployees} employees; you have ${seats}.`,
        );
      let customerId = tenant.billingCustomerId;
      if (!customerId) {
        const me = await platformDb().user.findUnique({
          where: { id: ctx().userId },
          select: { email: true },
        });
        customerId = await gateway.createCustomer({
          name: tenant.name,
          email: me?.email ?? '',
          tenantId: tid,
        });
        await platformDb().tenant.update({ where: { id: tid }, data: { billingCustomerId: customerId } });
      }
      const url = await gateway.checkout({
        customerId,
        tenantId: tid,
        planId: plan.id,
        planName: plan.name,
        currency,
        interval: b.interval,
        unitAmount: price.unitAmount.toFixed(4),
        providerPriceId: price.providerPriceId,
        seats,
        successUrl: `${appUrl}/settings/billing?checkout=done`,
        cancelUrl: `${appUrl}/settings/billing?checkout=cancelled`,
      });
      await audit(db(), {
        action: 'billing.checkout_started',
        entityType: 'Tenant',
        entityId: tid,
        changes: { plan: plan.code, seats, currency },
      });
      return { url };
    },

    /** The provider's hosted portal: payment methods, invoices, plan changes and cancellation. */
    async portal() {
      const tenant = await platformDb().tenant.findUnique({ where: { id: ctx().tenantId } });
      if (!tenant?.billingCustomerId)
        throw new ConflictError(
          'no_customer',
          'Subscribe first; billing details are managed after checkout.',
        );
      return {
        url: await gateway.portal({
          customerId: tenant.billingCustomerId,
          returnUrl: `${appUrl}/settings/billing`,
        }),
      };
    },

    /**
     * A webhook delivery: verified, stored once, applied once.
     * @param {Buffer} raw @param {string | undefined} signature
     */
    async webhook(raw, signature) {
      const event = gateway.parseWebhook(raw, signature);
      // One delivery at a time per event: a duplicate that arrives while the first is being applied is told to
      // retry (Stripe retries), and by then it is acknowledged as a duplicate.
      const lockKey = `webhook:stripe:${event.id}`;
      if (redis && !(await redis.set(lockKey, '1', 'PX', 60_000, 'NX')))
        throw new AppError(409, 'in_progress', 'This event is being processed');
      try {
        let row;
        try {
          row = await platformDb().paymentWebhookEvent.create({
            data: {
              id: newId(),
              provider: 'STRIPE',
              eventId: String(event.id),
              type: String(event.type).slice(0, 80),
              payload: event,
            },
          });
        } catch (err) {
          if (/** @type {any} */ (err)?.code !== 'P2002') throw err;
          row = await platformDb().paymentWebhookEvent.findUnique({
            where: { provider_eventId: { provider: 'STRIPE', eventId: String(event.id) } },
          });
          if (row?.processedAt) return { received: true, duplicate: true };
          // Stored earlier but not applied (a previous delivery failed half-way): apply it now.
        }
        const outcome = await runWithContext({ requestId: ctx()?.requestId ?? `webhook:${event.id}` }, () =>
          apply(event),
        );
        // Not found yet (out of order): leave unprocessed and ask the provider to retry later.
        if (outcome === 'unknown_subscription')
          throw new AppError(409, 'retry_later', 'Waiting for the subscription event');
        await platformDb().paymentWebhookEvent.update({
          where: { id: /** @type {any} */ (row).id },
          data: { processedAt: now() },
        });
        return { received: true, outcome };
      } finally {
        if (redis) await redis.del(lockKey);
      }
    },

    /**
     * Daily, per company (system context): usage snapshot, seat sync with the provider, and the lifecycle sweep.
     * @param {string} tenantId
     */
    async daily(tenantId) {
      const t = now();
      const day = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
      const out = await runWithContext({ requestId: `billing-daily:${tenantId}`, tenantId }, async () => {
        const activation = await db().monitoringActivation.findFirst({ where: { status: 'ACTIVE' } });
        const [activeEmployees, monitoredEmployees, docs, shots, sub] = await Promise.all([
          db().employee.count({ where: ACTIVE_EMPLOYEE }),
          activation
            ? db().monitoringAcknowledgement.count({
                where: { activationId: activation.id, employee: ACTIVE_EMPLOYEE },
              })
            : 0,
          db().employeeDocument.aggregate({ where: { deletedAt: null }, _sum: { sizeBytes: true } }),
          db().screenshotRecord.aggregate({ where: { status: { not: 'DELETED' } }, _sum: { bytes: true } }),
          db().subscription.findFirst({
            where: { status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] } },
            orderBy: { createdAt: 'desc' },
          }),
        ]);
        const storageBytes = BigInt(docs._sum.sizeBytes ?? 0) + BigInt(shots._sum.bytes ?? 0);
        await db().usageSnapshot.upsert({
          where: { tenantId_periodDate: { tenantId, periodDate: day } },
          create: { id: newId(), periodDate: day, activeEmployees, monitoredEmployees, storageBytes },
          update: { activeEmployees, monitoredEmployees, storageBytes },
        });
        let seatsSynced = false;
        const seats = Math.max(1, activeEmployees);
        if (sub?.providerSubscriptionId && gateway.configured && sub.seats !== seats) {
          await gateway.updateSeats(sub.providerSubscriptionId, seats);
          await db().subscription.update({ where: { id: sub.id }, data: { seats } });
          await audit(db(), {
            actorType: 'SYSTEM',
            action: 'billing.seats_synced',
            entityType: 'Subscription',
            entityId: sub.id,
            changes: { from: sub.seats, to: seats },
          });
          seatsSynced = true;
        }
        return {
          activeEmployees,
          monitoredEmployees,
          seatsSynced,
          hasActiveSubscription: Boolean(sub && sub.status !== 'PAST_DUE'),
        };
      });
      const tenant = await platformDb().tenant.findUnique({ where: { id: tenantId } });
      const decision = tenant
        ? sweepDecision({ ...tenant, hasActiveSubscription: out.hasActiveSubscription }, t, graceDays)
        : null;
      if (decision)
        await setTenantStatus(
          platformDb(),
          tenantId,
          decision.status,
          decision.reason,
          'billing.tenant_suspended',
        );
      return { ...out, suspended: Boolean(decision) };
    },

    /** Plan limit for adding people. @param {number} adding */
    async assertSeats(adding = 1) {
      const tenant = await platformDb().tenant.findUnique({
        where: { id: ctx().tenantId },
        include: { plan: true },
      });
      const max = tenant?.plan?.maxEmployees;
      if (!max) return;
      const n = await db().employee.count({ where: ACTIVE_EMPLOYEE });
      if (n + adding > max)
        throw new AppError(
          402,
          'plan_limit',
          `Your ${tenant.plan?.name} plan covers up to ${max} employees. Choose a larger plan to add more.`,
        );
    },

    /** Whether the company's plan includes a feature flag (e.g. monitoringAddon). @param {string} feature */
    async planHas(feature) {
      const tenant = await platformDb().tenant.findUnique({
        where: { id: ctx().tenantId },
        include: { plan: true },
      });
      return Boolean(/** @type {any} */ (tenant?.plan?.features)?.[feature]);
    },
  };
  return service;
}
