// @ts-check
/**
 * Super Admin (platform operators). Sees companies' metadata, plan, subscription, invoices and usage counts, and
 * can suspend, reactivate, extend trials and manage plans. It never sees company data (employees, payroll,
 * screenshots…): the platform context has no tenant, so the tenant-scoped client refuses every such query.
 * Break-glass access to company data is not part of this sprint. Every change is audited with the operator.
 */
import { newId } from '@hrms/shared/ids';
import { audit } from '../../lib/audit.js';
import { currentContext } from '../../lib/context.js';
import { platformDb } from '../../lib/db.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../../lib/errors.js';
import { markAccess } from '../../lib/route-registry.js';

const ctx = () => /** @type {any} */ (currentContext());

/**
 * Route guard for platform routes: a platform token (aud=platform) for a user who is still a platform admin,
 * with one of the allowed roles.
 * @param {{ jwt: { verify: Function } }} deps
 */
export function platformAccess({ jwt }) {
  return (/** @type {string[]} */ ...roles) =>
    markAccess(
      /** @type {import('express').RequestHandler} */ (
        async (req, _res, next) => {
          try {
            const m = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(req.get('authorization') ?? '');
            if (!m) throw new UnauthorizedError();
            let claims;
            try {
              claims = await jwt.verify(m[1], 'platform');
            } catch {
              throw new UnauthorizedError('invalid_token', 'Sign in to the platform console again');
            }
            const admin = await platformDb().platformAdmin.findUnique({
              where: { userId: String(claims.sub) },
            });
            if (!admin || admin.id !== claims.pa)
              throw new UnauthorizedError('invalid_token', 'Sign in to the platform console again');
            if (roles.length && !roles.includes(admin.role) && admin.role !== 'OWNER')
              throw new ForbiddenError();
            Object.assign(ctx(), { userId: admin.userId, platformAdmin: admin });
            next();
          } catch (e) {
            next(e);
          }
        }
      ),
      `platform:${roles.join('|') || 'any'}`,
    );
}

/** @param {any} t */
const tenantRow = (t) => ({
  id: t.id,
  name: t.name,
  slug: t.slug,
  status: t.status,
  statusReason: t.statusReason,
  countryCode: t.countryCode,
  region: t.region,
  plan: t.plan ? { code: t.plan.code, name: t.plan.name } : null,
  trialEndsAt: t.trialEndsAt,
  pastDueSince: t.pastDueSince,
  suspendedAt: t.suspendedAt,
  createdAt: t.createdAt,
  activeEmployees: t.usageSnapshots?.[0]?.activeEmployees ?? null,
});

/**
 * @param {{ billing: { setTenantStatus: Function, forgetStatus: Function }, now?: () => Date }} deps
 */
export function createPlatformService({ billing, now = () => new Date() }) {
  /** Audit a platform action against a company (or none). @param {string} action @param {string | null} tenantId @param {object} changes */
  const log = (action, tenantId, changes) =>
    audit(platformDb(), {
      tenantId,
      actorType: 'PLATFORM_ADMIN',
      actorUserId: ctx().userId,
      action,
      entityType: tenantId ? 'Tenant' : 'Plan',
      entityId: tenantId,
      changes,
    });

  /** The signed-in operator, for status changes made through billing. @param {string} note */
  const operator = (note) => ({
    actorType: /** @type {const} */ ('PLATFORM_ADMIN'),
    actorUserId: ctx().userId,
    note,
  });

  async function tenantOr404(/** @type {string} */ id) {
    const t = await platformDb().tenant.findUnique({ where: { id }, include: { plan: true } });
    if (!t) throw new NotFoundError();
    return t;
  }

  return {
    me: () => ({ role: ctx().platformAdmin.role, userId: ctx().userId }),

    /** @param {{ q?: string, status?: string }} q */
    async tenants(q) {
      const rows = await platformDb().tenant.findMany({
        where: {
          ...(q.status ? { status: /** @type {any} */ (q.status) } : {}),
          ...(q.q ? { OR: [{ name: { contains: q.q } }, { slug: { contains: q.q } }] } : {}),
        },
        include: { plan: true, usageSnapshots: { orderBy: { periodDate: 'desc' }, take: 1 } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      const counts = await platformDb().tenant.groupBy({ by: ['status'], _count: { _all: true } });
      return {
        counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
        data: rows.map(tenantRow),
      };
    },

    /** A company's billing and usage, and the platform actions taken on it. @param {string} id */
    async tenant(id) {
      const t = await platformDb().tenant.findUnique({
        where: { id },
        include: { plan: true, usageSnapshots: { orderBy: { periodDate: 'desc' }, take: 30 } },
      });
      if (!t) throw new NotFoundError();
      const [subscriptions, invoices, members, actions] = await Promise.all([
        platformDb().subscription.findMany({
          where: { tenantId: id },
          orderBy: { createdAt: 'desc' },
          take: 5,
        }),
        platformDb().invoice.findMany({ where: { tenantId: id }, orderBy: { issuedAt: 'desc' }, take: 12 }),
        platformDb().tenantMembership.count({ where: { tenantId: id, status: 'ACTIVE' } }),
        platformDb().auditLog.findMany({
          where: {
            tenantId: id,
            OR: [{ actorType: 'PLATFORM_ADMIN' }, { action: { startsWith: 'billing.' } }],
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
      ]);
      return {
        ...tenantRow(t),
        members,
        usage: t.usageSnapshots.map((u) => ({
          date: u.periodDate,
          activeEmployees: u.activeEmployees,
          monitoredEmployees: u.monitoredEmployees,
          storageBytes: Number(u.storageBytes),
        })),
        subscriptions: subscriptions.map((s) => ({
          id: s.id,
          status: s.status,
          seats: s.seats,
          currency: s.currency,
          currentPeriodEnd: s.currentPeriodEnd,
          cancelAt: s.cancelAt,
        })),
        invoices: invoices.map((i) => ({
          number: i.number,
          status: i.status,
          currency: i.currency,
          total: i.total.toFixed(4),
          issuedAt: i.issuedAt,
        })),
        actions: actions.map((a) => ({
          action: a.action,
          actorType: a.actorType,
          changes: a.changes,
          at: a.createdAt,
        })),
      };
    },

    /** @param {string} id @param {string} reason */
    async suspend(id, reason) {
      const t = await tenantOr404(id);
      if (t.status === 'SUSPENDED')
        throw new ConflictError('already_suspended', 'This company is already suspended');
      await billing.setTenantStatus(
        platformDb(),
        id,
        'SUSPENDED',
        reason,
        'platform.tenant_suspended',
        operator(reason),
      );
      return tenantRow(await tenantOr404(id));
    },

    /** Back to ACTIVE when paid, otherwise a trial of `trialDays`. @param {string} id @param {{ reason: string, trialDays: number }} b */
    async reactivate(id, b) {
      const t = await tenantOr404(id);
      if (!['SUSPENDED', 'CANCELLED'].includes(t.status))
        throw new ConflictError('not_suspended', 'This company is not suspended or cancelled');
      const paid = await platformDb().subscription.count({
        where: { tenantId: id, status: { in: ['ACTIVE', 'TRIALING'] } },
      });
      if (!paid)
        await platformDb().tenant.update({
          where: { id },
          data: { trialEndsAt: new Date(now().getTime() + b.trialDays * 86_400_000) },
        });
      await billing.setTenantStatus(
        platformDb(),
        id,
        paid ? 'ACTIVE' : 'TRIAL',
        null,
        'platform.tenant_reactivated',
        operator(b.reason),
      );
      return tenantRow(await tenantOr404(id));
    },

    /** @param {string} id @param {{ days: number, reason: string }} b */
    async extendTrial(id, b) {
      const t = await tenantOr404(id);
      if (t.status !== 'TRIAL')
        throw new ConflictError('not_trial', 'Only a company on a trial can have it extended');
      const from = t.trialEndsAt && t.trialEndsAt > now() ? t.trialEndsAt : now();
      await platformDb().tenant.update({
        where: { id },
        data: { trialEndsAt: new Date(from.getTime() + b.days * 86_400_000) },
      });
      await billing.forgetStatus(id);
      await log('platform.trial_extended', id, { days: b.days, reason: b.reason });
      return tenantRow(await tenantOr404(id));
    },

    async plans() {
      const rows = await platformDb().plan.findMany({
        include: { planPrices: true, _count: { select: { tenants: true } } },
        orderBy: { code: 'asc' },
      });
      return rows.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        isPublic: p.isPublic,
        maxEmployees: p.maxEmployees,
        screenshotRetentionMaxDays: p.screenshotRetentionMaxDays,
        features: p.features,
        companies: p._count.tenants,
        prices: p.planPrices.map((x) => ({
          currency: x.currency,
          interval: x.interval,
          unitAmount: x.unitAmount.toFixed(4),
          providerPriceId: x.providerPriceId,
        })),
      }));
    },

    /** @param {any} b */
    async createPlan(b) {
      try {
        const p = await platformDb().plan.create({ data: { id: newId(), ...b } });
        await log('platform.plan_created', null, { code: p.code });
        return { id: p.id, code: p.code };
      } catch (err) {
        if (/** @type {any} */ (err)?.code === 'P2002')
          throw new ConflictError('plan_exists', 'A plan with this code exists');
        throw err;
      }
    },

    /** @param {string} id @param {any} b */
    async updatePlan(id, b) {
      if (!(await platformDb().plan.findUnique({ where: { id } }))) throw new NotFoundError();
      await platformDb().plan.update({ where: { id }, data: b });
      await log('platform.plan_updated', null, { id, fields: Object.keys(b) });
      return { id };
    },

    /** Sets one price (amount is a decimal string; prices apply to new checkouts). @param {string} id @param {{ currency: string, interval: string, unitAmount: string }} b */
    async setPrice(id, b) {
      if (!(await platformDb().plan.findUnique({ where: { id } }))) throw new NotFoundError();
      if (!(await platformDb().currency.findUnique({ where: { code: b.currency } })))
        throw new ValidationError([{ path: 'body.currency', message: 'Unknown currency' }]);
      const key = {
        planId_currency_interval: {
          planId: id,
          currency: b.currency,
          interval: /** @type {any} */ (b.interval),
        },
      };
      await platformDb().planPrice.upsert({
        where: key,
        create: {
          id: newId(),
          planId: id,
          currency: b.currency,
          interval: /** @type {any} */ (b.interval),
          unitAmount: b.unitAmount,
        },
        update: { unitAmount: b.unitAmount, providerPriceId: null },
      });
      await log('platform.price_set', null, { planId: id, ...b });
      return { ok: true };
    },

    /** Provider events not applied yet (operations view). */
    async webhookEvents() {
      const rows = await platformDb().paymentWebhookEvent.findMany({
        where: { processedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      return rows.map((e) => ({
        id: e.id,
        provider: e.provider,
        eventId: e.eventId,
        type: e.type,
        createdAt: e.createdAt,
      }));
    },

    /** Platform actions (who did what, on which company). */
    async auditLog() {
      const rows = await platformDb().auditLog.findMany({
        where: { OR: [{ actorType: 'PLATFORM_ADMIN' }, { action: { startsWith: 'platform.' } }] },
        orderBy: { createdAt: 'desc' },
        take: 300,
      });
      return rows.map((a) => ({
        action: a.action,
        tenantId: a.tenantId,
        actorUserId: a.actorUserId,
        changes: a.changes,
        ip: a.ipAddress,
        at: a.createdAt,
      }));
    },
  };
}
