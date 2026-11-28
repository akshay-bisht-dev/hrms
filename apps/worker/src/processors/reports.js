// @ts-check
import { z } from 'zod';
import { runWithContext } from '@hrms/backend/lib/context.js';

/** Payload schemas per job name in the `reports` queue. Unknown job names fail permanently. */
export const ReportJobs = {
  'report-export': z.object({ tenantId: z.uuid(), exportId: z.uuid() }).strict(),
  /** Repeatable (daily): delete export files older than 7 days, in every company. */
  'reports-expire': z.object({}).strict(),
  'reports-expire-tenant': z.object({ tenantId: z.uuid() }).strict(),
};

/**
 * @param {{ reports: any, platformDb: () => any, queue: { add: Function }, logger: import('pino').Logger, now?: () => Date }} deps
 */
export function createReportsProcessor({ reports, platformDb, queue, logger, now = () => new Date() }) {
  return async (/** @type {import('bullmq').Job} */ job) => {
    const schema = ReportJobs[/** @type {keyof typeof ReportJobs} */ (job.name)];
    if (!schema) throw new Error(`Unknown reports job: ${job.name}`);
    const data = /** @type {any} */ (schema.parse(job.data));
    const inTenant = (/** @type {() => Promise<any>} */ fn) =>
      runWithContext({ requestId: `job-${job.id}`, tenantId: data.tenantId }, async () => await fn());
    switch (job.name) {
      case 'report-export': {
        const out = await inTenant(() => reports.build(data.exportId));
        logger.info({ tenantId: data.tenantId, exportId: data.exportId, ...out }, 'Export built');
        return out;
      }
      case 'reports-expire': {
        const tenants = await platformDb().tenant.findMany({ select: { id: true } });
        const day = now().toISOString().slice(0, 10).replace(/-/g, '');
        for (const t of tenants)
          await queue.add(
            'reports-expire-tenant',
            { tenantId: t.id },
            { jobId: `reports-expire-${t.id}-${day}` },
          );
        return { tenants: tenants.length };
      }
      case 'reports-expire-tenant':
        return inTenant(() => reports.expire());
      default:
        throw new Error(`Unknown reports job: ${job.name}`);
    }
  };
}
