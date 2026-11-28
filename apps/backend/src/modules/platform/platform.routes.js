// @ts-check
import { Router } from 'express';
import {
  ExtendTrialBody,
  PlanBody,
  PlanPatch,
  PlatformLoginBody,
  PriceBody,
  ReactivateBody,
  ReasonBody,
  TenantQuery,
} from '@hrms/shared/schemas/platform';
import { IdParams } from '../../lib/crud.js';
import { ipRateLimit } from '../../middleware/rate-limit.js';
import { validate } from '../../middleware/validate.js';
import { registry } from '../../openapi/registry.js';

const BASE = '/api/v1/platform';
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
    tags: ['Platform (Super Admin)'],
    summary,
    responses: { 200: { description: 'OK' } },
    ...extra,
  });
const byId = { request: { params: IdParams } };
doc('post', '/auth/login', 'Platform sign-in: password and a two-step code together (15-minute token)', {
  request: json(PlatformLoginBody),
});
doc('get', '/me', 'The signed-in platform operator');
doc('get', '/tenants', 'Companies with plan, status and size', { request: { query: TenantQuery } });
doc('get', '/tenants/{id}', 'One company: billing, usage and platform actions (no company data)', byId);
doc('post', '/tenants/{id}/suspend', 'Suspend a company', {
  request: { params: IdParams, ...json(ReasonBody) },
});
doc('post', '/tenants/{id}/reactivate', 'Reactivate a company', {
  request: { params: IdParams, ...json(ReactivateBody) },
});
doc('post', '/tenants/{id}/extend-trial', 'Extend a trial', {
  request: { params: IdParams, ...json(ExtendTrialBody) },
});
doc('get', '/plans', 'Plans and prices');
doc('post', '/plans', 'Create a plan', { request: json(PlanBody) });
doc('patch', '/plans/{id}', 'Change a plan', { request: { params: IdParams, ...json(PlanPatch) } });
doc('put', '/plans/{id}/prices', 'Set a price for a currency and interval', {
  request: { params: IdParams, ...json(PriceBody) },
});
doc('get', '/webhook-events', 'Payment events received but not applied yet');
doc('get', '/audit', 'Platform actions');

/**
 * @param {{ access: any, platform: any, platformGuard: (...roles: string[]) => any, auth: any, redis?: any, loginLimitPerMin?: number }} deps
 */
export function platformRouter({ access, platform, platformGuard, auth, redis, loginLimitPerMin = 20 }) {
  const r = Router();
  const limit = redis
    ? ipRateLimit({ redis, name: 'platform-login', windowSec: 60, limit: loginLimitPerMin })
    : (/** @type {any} */ _q, /** @type {any} */ _s, /** @type {any} */ n) => n();
  const any = platformGuard();
  const billingOps = platformGuard('BILLING');
  const support = platformGuard('SUPPORT', 'BILLING');
  const owner = platformGuard('OWNER');
  const security = platformGuard('SECURITY');
  r.post('/auth/login', access.public(), limit, validate({ body: PlatformLoginBody }), async (req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .json(await auth.platformLogin(req.body, { ip: req.ip, userAgent: req.get('user-agent') })),
  );
  r.get('/me', any, async (_req, res) => res.json(platform.me()));
  r.get('/tenants', support, validate({ query: TenantQuery }), async (req, res) =>
    res.json(await platform.tenants(/** @type {any} */ (req.query))),
  );
  r.get('/tenants/:id', support, validate({ params: IdParams }), async (req, res) =>
    res.json(await platform.tenant(req.params.id)),
  );
  r.post(
    '/tenants/:id/suspend',
    billingOps,
    validate({ params: IdParams, body: ReasonBody }),
    async (req, res) => res.json(await platform.suspend(req.params.id, req.body.reason)),
  );
  r.post(
    '/tenants/:id/reactivate',
    billingOps,
    validate({ params: IdParams, body: ReactivateBody }),
    async (req, res) => res.json(await platform.reactivate(req.params.id, req.body)),
  );
  r.post(
    '/tenants/:id/extend-trial',
    support,
    validate({ params: IdParams, body: ExtendTrialBody }),
    async (req, res) => res.json(await platform.extendTrial(req.params.id, req.body)),
  );
  r.get('/plans', support, async (_req, res) => res.json({ data: await platform.plans() }));
  r.post('/plans', owner, validate({ body: PlanBody }), async (req, res) =>
    res.status(201).json(await platform.createPlan(req.body)),
  );
  r.patch('/plans/:id', owner, validate({ params: IdParams, body: PlanPatch }), async (req, res) =>
    res.json(await platform.updatePlan(req.params.id, req.body)),
  );
  r.put('/plans/:id/prices', billingOps, validate({ params: IdParams, body: PriceBody }), async (req, res) =>
    res.json(await platform.setPrice(req.params.id, req.body)),
  );
  r.get('/webhook-events', billingOps, async (_req, res) =>
    res.json({ data: await platform.webhookEvents() }),
  );
  r.get('/audit', security, async (_req, res) => res.json({ data: await platform.auditLog() }));
  return r;
}
