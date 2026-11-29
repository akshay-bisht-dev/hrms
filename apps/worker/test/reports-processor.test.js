import { createReportsProcessor } from '../src/processors/reports.js';

const logger = { info() {} };
const T = '11111111-1111-4111-8111-111111111111';
const E = '22222222-2222-4222-8222-222222222222';

test('expiry fans out to every company with one job id per day', async () => {
  const added = [];
  const p = createReportsProcessor({
    reports: {},
    platformDb: () => ({ tenant: { findMany: async () => [{ id: T }] } }),
    queue: { add: async (...a) => added.push(a) },
    logger,
    now: () => new Date('2026-12-01T03:00:00Z'),
  });
  expect(await p({ id: '1', name: 'reports-expire', data: {} })).toEqual({ tenants: 1 });
  expect(added).toEqual([
    ['reports-expire-tenant', { tenantId: T }, { jobId: `reports-expire-${T}-20261201` }],
  ]);
});

test('an export job builds inside its company; unknown jobs and bad payloads fail', async () => {
  const seen = [];
  const p = createReportsProcessor({
    reports: { build: async (id) => (seen.push(id), { rows: 3 }) },
    platformDb: () => ({}),
    queue: { add: async () => {} },
    logger,
  });
  expect(await p({ id: '2', name: 'report-export', data: { tenantId: T, exportId: E } })).toEqual({
    rows: 3,
  });
  expect(seen).toEqual([E]);
  await expect(p({ id: '3', name: 'nope', data: {} })).rejects.toThrow(/Unknown reports job/);
  await expect(p({ id: '4', name: 'report-export', data: { tenantId: 'x', exportId: E } })).rejects.toThrow();
});
