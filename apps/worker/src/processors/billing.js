// @ts-check
import { z } from 'zod';
import { LIVE_TENANT_STATUSES } from './work-sessions.js';

/** Payload schemas per job name in the `billing` queue. Unknown job names fail permanently. */
export const BillingJobs = {
  /** Repeatable (daily): one job per company still billed (trial, active, past due). */
  'billing-daily': z.object({}).strict(),
  'billing-daily-tenant': z.object({ tenantId: z.uuid() }).strict(),
};

/**
 * Usage snapshot, seat sync with the payment provider, and the trial / past-due sweep, per company.
 * @param {{ billing: any, platformDb: () => any, queue: { add: Function }, logger: import('pino').Logger, now?: () => Date }} deps
 */
export function createBillingProcessor({ billing, platformDb, queue, logger, now = () => new Date() }) {
  return async (/** @type {import('bullmq').Job} */ job) => {
    const schema = BillingJobs[/** @type {keyof typeof BillingJobs} */ (job.name)];
    if (!schema) throw new Error(`Unknown billing job: ${job.name}`);
    const data = /** @type {any} */ (schema.parse(job.data));
    switch (job.name) {
      case 'billing-daily': {
        const tenants = await platformDb().tenant.findMany({
          where: { status: { in: LIVE_TENANT_STATUSES } },
          select: { id: true },
        });
        const day = now().toISOString().slice(0, 10).replace(/-/g, '');
        for (const t of tenants)
          await queue.add('billing-daily-tenant', { tenantId: t.id }, { jobId: `billing-${t.id}-${day}` });
        return { tenants: tenants.length };
      }
      case 'billing-daily-tenant': {
        const out = await billing.daily(data.tenantId);
        if (out.suspended || out.seatsSynced)
          logger.info({ tenantId: data.tenantId, ...out }, 'Billing updated');
        return out;
      }
      default:
        throw new Error(`Unknown billing job: ${job.name}`);
    }
  };
}
