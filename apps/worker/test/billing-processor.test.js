import { createBillingProcessor } from '../src/processors/billing.js';

const T1 = '01a21400-0000-7000-8000-000000000001';

test('daily billing fans out once a day per billed company and runs each', async () => {
  const added = [];
  const ran = [];
  const process = createBillingProcessor({
    platformDb: () => ({ tenant: { findMany: async () => [{ id: T1 }] } }),
    queue: { add: async (name, data, opts) => added.push({ name, data, jobId: opts.jobId }) },
    billing: {
      daily: async (id) => (ran.push(id), { activeEmployees: 3, suspended: false, seatsSynced: false }),
    },
    logger: { info() {} },
    now: () => new Date('2026-11-28T03:00:00Z'),
  });
  expect(await process({ id: '1', name: 'billing-daily', data: {} })).toEqual({ tenants: 1 });
  expect(added).toEqual([
    { name: 'billing-daily-tenant', data: { tenantId: T1 }, jobId: `billing-${T1}-20261128` },
  ]);
  await process({ id: '2', name: 'billing-daily-tenant', data: { tenantId: T1 } });
  expect(ran).toEqual([T1]);
  await expect(process({ id: '3', name: 'nope', data: {} })).rejects.toThrow(/Unknown billing job/);
});
