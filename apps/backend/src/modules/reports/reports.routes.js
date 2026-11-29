// @ts-check
import { Router } from 'express';
import { AnalyticsQuery, ExportBody } from '@hrms/shared/schemas/reports';
import { IdParams } from '../../lib/crud.js';
import { validate } from '../../middleware/validate.js';
import { registry } from '../../openapi/registry.js';

const BASE = '/api/v1/reports';
const doc = (
  /** @type {string} */ method,
  /** @type {string} */ path,
  /** @type {string} */ summary,
  extra = {},
) =>
  registry.registerPath({
    method: /** @type {any} */ (method),
    path: `${BASE}${path}`,
    tags: ['Reports'],
    summary,
    responses: { 200: { description: 'OK' } },
    ...extra,
  });
doc('get', '/catalog', 'Exports and whether you can run each');
doc(
  'get',
  '/analytics',
  'Company figures (reports.view): headcount, joiners and leavers, attrition, attendance and leave mix',
  {
    request: { query: AnalyticsQuery },
  },
);
doc(
  'post',
  '/exports',
  'Ask for an export (reports.export with two-step verification, plus the module permission)',
  {
    request: { body: { content: { 'application/json': { schema: ExportBody } } } },
  },
);
doc('get', '/exports', 'Your exports');
doc('post', '/exports/{id}/download', 'A 60-second download link for your own export (logged)', {
  request: { params: IdParams },
});

/** @param {{ access: any, reports: ReturnType<typeof import('./reports.service.js').createReportsService> }} deps */
export function reportsRouter({ access, reports }) {
  const r = Router();
  const exporter = access.permission('reports.export');
  r.get('/catalog', access.authenticated(), (_req, res) => res.json({ data: reports.catalog() }));
  r.get(
    '/analytics',
    access.permission('reports.view'),
    validate({ query: AnalyticsQuery }),
    async (req, res) =>
      res.set('Cache-Control', 'no-store').json(await reports.analytics(/** @type {any} */ (req.query))),
  );
  r.post('/exports', exporter, validate({ body: ExportBody }), async (req, res) =>
    res.status(202).json(await reports.request(req.body)),
  );
  r.get('/exports', exporter, async (_req, res) =>
    res.set('Cache-Control', 'no-store').json({ data: await reports.mine() }),
  );
  r.post('/exports/:id/download', exporter, validate({ params: IdParams }), async (req, res) =>
    res.set('Cache-Control', 'no-store').json(await reports.download(req.params.id)),
  );
  return r;
}
