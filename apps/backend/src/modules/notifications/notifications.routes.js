// @ts-check
import { Router } from 'express';
import {
  NotificationListQuery,
  PreferencesBody,
  TemplateBody,
  TemplateKeyParams,
} from '@hrms/shared/schemas/notifications';
import { IdParams } from '../../lib/crud.js';
import { validate } from '../../middleware/validate.js';
import { registry } from '../../openapi/registry.js';

const json = (/** @type {any} */ schema) => ({ body: { content: { 'application/json': { schema } } } });
const docAt =
  (/** @type {string} */ base, /** @type {string} */ tag) =>
  (/** @type {string} */ method, /** @type {string} */ path, /** @type {string} */ summary, extra = {}) =>
    registry.registerPath({
      method: /** @type {any} */ (method),
      path: `${base}${path}`,
      tags: [tag],
      summary,
      responses: { 200: { description: 'OK' } },
      ...extra,
    });
const n = docAt('/api/v1/notifications', 'Notifications');
n('get', '', 'Your notifications, newest first', { request: { query: NotificationListQuery } });
n('get', '/unread-count', 'How many are unread');
n('post', '/{id}/read', 'Mark one as read', { request: { params: IdParams } });
n('post', '/read-all', 'Mark all as read');
n('get', '/preferences', 'Email on or off per category');
n('put', '/preferences', 'Change email preferences', { request: json(PreferencesBody) });
const t = docAt('/api/v1/notification-templates', 'Notifications');
t('get', '', 'Notification wording: defaults and the company’s changes (company.profile.manage)');
t('put', '/{key}', 'Change the wording of one notification', {
  request: { params: TemplateKeyParams, ...json(TemplateBody) },
});
t('delete', '/{key}', 'Go back to the default wording', { request: { params: TemplateKeyParams } });
t('post', '/{key}/preview', 'Preview wording with sample values', {
  request: { params: TemplateKeyParams, ...json(TemplateBody) },
});

/** @param {{ access: any, notifications: ReturnType<typeof import('./notifications.service.js').createNotificationsService> }} deps */
export function notificationsRouter({ access, notifications }) {
  const r = Router();
  const me = access.authenticated();
  r.get('/', me, validate({ query: NotificationListQuery }), async (req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .json({ data: await notifications.list(/** @type {any} */ (req.query)) }),
  );
  r.get('/unread-count', me, async (_req, res) =>
    res.set('Cache-Control', 'no-store').json({ count: await notifications.unreadCount() }),
  );
  r.post('/read-all', me, async (_req, res) => res.json(await notifications.markAllRead()));
  r.get('/preferences', me, async (_req, res) => res.json(await notifications.preferences()));
  r.put('/preferences', me, validate({ body: PreferencesBody }), async (req, res) =>
    res.json(await notifications.setPreferences(req.body)),
  );
  r.post('/:id/read', me, validate({ params: IdParams }), async (req, res) =>
    res.json(await notifications.markRead(req.params.id)),
  );
  return r;
}

/** @param {{ access: any, notifications: ReturnType<typeof import('./notifications.service.js').createNotificationsService> }} deps */
export function notificationTemplatesRouter({ access, notifications }) {
  const r = Router();
  const manage = access.permission('company.profile.manage');
  r.get('/', manage, async (_req, res) => res.json({ data: await notifications.templates() }));
  r.put('/:key', manage, validate({ params: TemplateKeyParams, body: TemplateBody }), async (req, res) =>
    res.json(await notifications.setTemplate(req.params.key, req.body)),
  );
  r.delete('/:key', manage, validate({ params: TemplateKeyParams }), async (req, res) =>
    res.json(await notifications.resetTemplate(req.params.key)),
  );
  r.post(
    '/:key/preview',
    manage,
    validate({ params: TemplateKeyParams, body: TemplateBody }),
    async (req, res) => res.json(notifications.preview(req.params.key, req.body)),
  );
  return r;
}
