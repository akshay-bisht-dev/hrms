// @ts-check
import { Router } from 'express';
import {
  CloseBody,
  PrivacyListQuery,
  RecordRequestBody,
  SelfRequestBody,
} from '@hrms/shared/schemas/privacy';
import { IdParams } from '../../lib/crud.js';
import { validate } from '../../middleware/validate.js';
import { registry } from '../../openapi/registry.js';

const BASE = '/api/v1/privacy';
const json = (/** @type {any} */ schema) => ({ body: { content: { 'application/json': { schema } } } });
const doc = (
  /** @type {string} */ method,
  /** @type {string} */ path,
  /** @type {string} */ summary,
  extra = {},
) =>
  registry.registerPath({
    method: /** @type {any} */ (method),
    path: `${BASE}${path}`,
    tags: ['Privacy requests'],
    summary,
    responses: { 200: { description: 'OK' } },
    ...extra,
  });
const byId = { request: { params: IdParams } };
doc('get', '/regimes', 'Privacy regimes and response deadlines (provisional, not legally reviewed)');
doc(
  'post',
  '/requests/me',
  'Ask for access, a copy, correction, erasure, objection or restriction of your data',
  {
    request: json(SelfRequestBody),
  },
);
doc('get', '/requests/me', 'Your privacy requests');
doc('get', '/requests', 'Requests you handle (privacy.requests.manage)', {
  request: { query: PrivacyListQuery },
});
doc('post', '/requests', 'Record a request received by email, letter or phone', {
  request: json(RecordRequestBody),
});
doc('get', '/requests/{id}', 'One request (the person who asked, or a handler)', byId);
doc('post', '/requests/{id}/start', 'Start handling a request', byId);
doc('post', '/requests/{id}/export', 'Access or copy: build the person’s data as JSON', byId);
doc(
  'post',
  '/requests/{id}/export/download',
  'A 60-second link to the export (the person or a handler)',
  byId,
);
doc('get', '/requests/{id}/erasure-plan', 'What erasure removes and what the law keeps', byId);
doc('post', '/requests/{id}/erase', 'Anonymise a person who has left (irreversible)', byId);
doc('post', '/requests/{id}/close', 'Close with an outcome the person can read', {
  request: { params: IdParams, ...json(CloseBody) },
});

/** @param {{ access: any, privacy: ReturnType<typeof import('./privacy.service.js').createPrivacyService> }} deps */
export function privacyRouter({ access, privacy }) {
  const r = Router();
  const me = access.authenticated();
  const handle = access.permission('privacy.requests.manage');
  const id = validate({ params: IdParams });
  r.get('/regimes', me, (_req, res) => res.json(privacy.regimes()));
  r.post('/requests/me', me, validate({ body: SelfRequestBody }), async (req, res) =>
    res.status(201).json(await privacy.createOwn(req.body)),
  );
  r.get('/requests/me', me, async (_req, res) => res.json({ data: await privacy.mine() }));
  r.get('/requests', handle, validate({ query: PrivacyListQuery }), async (req, res) =>
    res.json({ data: await privacy.list(/** @type {any} */ (req.query)) }),
  );
  r.post('/requests', handle, validate({ body: RecordRequestBody }), async (req, res) =>
    res.status(201).json(await privacy.record(req.body)),
  );
  r.get('/requests/:id', me, id, async (req, res) => res.json(await privacy.get(req.params.id)));
  r.post('/requests/:id/start', handle, id, async (req, res) => res.json(await privacy.start(req.params.id)));
  r.post('/requests/:id/export', handle, id, async (req, res) =>
    res.json(await privacy.buildExport(req.params.id)),
  );
  r.post('/requests/:id/export/download', me, id, async (req, res) =>
    res.set('Cache-Control', 'no-store').json(await privacy.downloadExport(req.params.id)),
  );
  r.get('/requests/:id/erasure-plan', handle, id, async (req, res) =>
    res.json(await privacy.erasurePlan(req.params.id)),
  );
  r.post('/requests/:id/erase', handle, id, async (req, res) => res.json(await privacy.erase(req.params.id)));
  r.post('/requests/:id/close', handle, validate({ params: IdParams, body: CloseBody }), async (req, res) =>
    res.json(await privacy.close(req.params.id, req.body)),
  );
  return r;
}
