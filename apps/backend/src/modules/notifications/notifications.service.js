// @ts-check
/**
 * In-app notifications, email per person's preferences, and company wording overrides.
 * Email carries only the title, a short line and a link: details stay in the app (XC-01).
 */
import { newId } from '@hrms/shared/ids';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES, fillTemplate } from '@hrms/shared/notifications';
import { templateErrors } from '@hrms/shared/schemas/notifications';
import { audit } from '../../lib/audit.js';
import { currentContext } from '../../lib/context.js';
import { db, platformDb } from '../../lib/db.js';
import { NotFoundError, ValidationError } from '../../lib/errors.js';

const ctx = () => /** @type {any} */ (currentContext());
const LOCALE = 'en';

/**
 * @param {{ queues: { notifications: { add: Function } }, appUrl: string, logger?: { warn: Function } }} deps
 */
export function createNotificationsService({ queues, appUrl, logger }) {
  /** The company's wording for a type, if it changed it. @param {string} tenantId @param {string} key */
  const override = (tenantId, key) =>
    platformDb().messageTemplate.findFirst({
      where: { tenantId, key, locale: LOCALE, channel: 'EMAIL' },
      orderBy: { version: 'desc' },
    });

  /** Email on/off for each category (default on). @param {string} userId */
  async function preferencesOf(userId) {
    const rows = await db().notificationPreference.findMany({ where: { userId } });
    const map = Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c, true]));
    for (const r of rows) map[r.category] = r.email;
    return map;
  }

  const service = {
    /**
     * Sends one event to people (by employee or user). The person who caused it is not notified.
     * @param {import('../../lib/notify.js').NotifyEvent} e
     */
    async send(e) {
      const type = NOTIFICATION_TYPES[e.type];
      if (!type) throw new Error(`Unknown notification type ${e.type}`);
      const tenantId = ctx().tenantId;
      const employees = (e.toEmployees ?? []).filter(Boolean);
      const fromEmployees = employees.length
        ? await db().tenantMembership.findMany({
            where: { employeeId: { in: /** @type {string[]} */ (employees) }, status: 'ACTIVE' },
            select: { userId: true },
          })
        : [];
      const userIds = [
        ...new Set([...(e.toUsers ?? []).filter(Boolean), ...fromEmployees.map((m) => m.userId)]),
      ].filter((u) => u !== ctx().userId);
      if (!userIds.length) return;
      const params = Object.fromEntries(
        Object.entries(e.params ?? {})
          .filter(([k]) => type.params.includes(k))
          .map(([k, v]) => [k, String(v)]),
      );
      const custom = await override(tenantId, e.type);
      const title = fillTemplate(custom?.subject ?? type.title, params).slice(0, 200);
      const body = fillTemplate(type.body, params);
      await db().notification.createMany({
        data: userIds.map((u) => ({
          id: newId(),
          recipientUserId: /** @type {string} */ (u),
          type: e.type,
          title,
          body,
          link: type.link,
        })),
      });
      // Email: only to people who keep this category on.
      const off = await db().notificationPreference.findMany({
        where: { userId: { in: /** @type {string[]} */ (userIds) }, category: type.category, email: false },
        select: { userId: true },
      });
      const muted = new Set(off.map((o) => o.userId));
      const recipients = await platformDb().user.findMany({
        where: {
          id: { in: /** @type {string[]} */ (userIds.filter((u) => !muted.has(u))) },
          status: 'ACTIVE',
        },
        select: { email: true },
      });
      const tenant = await platformDb().tenant.findUnique({
        where: { id: tenantId },
        select: { name: true },
      });
      const text = fillTemplate(custom?.body ?? type.email, params);
      for (const r of recipients)
        await queues.notifications.add(
          'email',
          {
            template: 'notice',
            to: r.email,
            data: { title, text, company: tenant?.name ?? '', url: `${appUrl}${type.link}` },
          },
          { attempts: 5, backoff: { type: 'exponential', delay: 30_000 }, removeOnComplete: 1000 },
        );
    },

    /** Notifier for lib/notify.js: logs instead of throwing. @param {import('../../lib/notify.js').NotifyEvent} e */
    async safeSend(e) {
      try {
        await service.send(e);
      } catch (err) {
        logger?.warn(
          { err: String(/** @type {any} */ (err)?.message ?? err), type: e.type },
          'notification failed',
        );
      }
    },

    /** @param {{ unread?: string, before?: string, limit: number }} q */
    async list(q) {
      const where = {
        recipientUserId: ctx().userId,
        ...(q.unread === 'true' ? { readAt: null } : {}),
        ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
      };
      const rows = await db().notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: q.limit });
      return rows.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        body: n.body,
        link: n.link,
        readAt: n.readAt,
        createdAt: n.createdAt,
      }));
    },

    async unreadCount() {
      return db().notification.count({ where: { recipientUserId: ctx().userId, readAt: null } });
    },

    /** @param {string} id */
    async markRead(id) {
      const r = await db().notification.updateMany({
        where: { id, recipientUserId: ctx().userId, readAt: null },
        data: { readAt: new Date() },
      });
      if (!r.count && !(await db().notification.findFirst({ where: { id, recipientUserId: ctx().userId } })))
        throw new NotFoundError();
      return { ok: true };
    },

    async markAllRead() {
      const r = await db().notification.updateMany({
        where: { recipientUserId: ctx().userId, readAt: null },
        data: { readAt: new Date() },
      });
      return { updated: r.count };
    },

    async preferences() {
      return { email: await preferencesOf(ctx().userId) };
    },

    /** @param {{ email: Record<string, boolean> }} b */
    async setPreferences(b) {
      for (const [category, email] of Object.entries(b.email))
        await db().notificationPreference.upsert({
          where: { tenantId_userId_category: { tenantId: ctx().tenantId, userId: ctx().userId, category } },
          create: { userId: ctx().userId, category, email },
          update: { email },
        });
      return service.preferences();
    },

    /** Catalog with the company's wording where it changed it. */
    async templates() {
      const tenantId = ctx().tenantId;
      const rows = await platformDb().messageTemplate.findMany({
        where: { tenantId, locale: LOCALE, channel: 'EMAIL' },
        orderBy: { version: 'desc' },
      });
      return Object.entries(NOTIFICATION_TYPES).map(([key, t]) => {
        const custom = rows.find((r) => r.key === key);
        return {
          key,
          label: t.label,
          category: t.category,
          placeholders: t.params,
          default: { title: t.title, email: t.email },
          current: custom
            ? { title: custom.subject ?? t.title, email: custom.body, version: custom.version }
            : null,
        };
      });
    },

    /** New version of the company's wording. @param {string} key @param {{ title: string, email: string }} b */
    async setTemplate(key, b) {
      const errors = templateErrors(key, b);
      if (errors.length) throw new ValidationError(errors);
      const tenantId = ctx().tenantId;
      const last = await override(tenantId, key);
      const version = (last?.version ?? 0) + 1;
      await platformDb().messageTemplate.create({
        data: {
          id: newId(),
          tenantId,
          key,
          locale: LOCALE,
          channel: 'EMAIL',
          version,
          subject: b.title,
          body: b.email,
        },
      });
      await audit(db(), {
        action: 'notification.template_changed',
        entityType: 'MessageTemplate',
        entityId: null,
        changes: { key, version },
      });
      return { key, version };
    },

    /** Back to the default wording (the audit log records the change). @param {string} key */
    async resetTemplate(key) {
      const tenantId = ctx().tenantId;
      const r = await platformDb().messageTemplate.deleteMany({
        where: { tenantId, key, locale: LOCALE, channel: 'EMAIL' },
      });
      await audit(db(), {
        action: 'notification.template_reset',
        entityType: 'MessageTemplate',
        entityId: null,
        changes: { key, removedVersions: r.count },
      });
      return { key, reset: true };
    },

    /** Preview with sample values. @param {string} key @param {{ title: string, email: string }} b */
    preview(key, b) {
      const errors = templateErrors(key, b);
      if (errors.length) throw new ValidationError(errors);
      const t = NOTIFICATION_TYPES[key];
      const sample = Object.fromEntries(t.params.map((p) => [p, SAMPLE[p] ?? p]));
      return { title: fillTemplate(b.title, sample), email: fillTemplate(b.email, sample) };
    },
  };
  return service;
}

/** @type {Record<string, string>} */
const SAMPLE = {
  employee: 'Asha Rao',
  leaveType: 'Annual leave',
  from: '2026-12-01',
  to: '2026-12-03',
  decision: 'approved',
  date: '2026-12-01',
  week: '2026-11-30',
  period: 'November 2026',
  outcome: 'restored',
  report: 'Headcount',
  type: 'access',
  due: '2026-12-31',
};
