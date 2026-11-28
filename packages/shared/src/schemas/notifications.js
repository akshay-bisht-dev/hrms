// @ts-check
import { z } from 'zod';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES, placeholdersIn } from '../notifications.js';

export const NotificationListQuery = z
  .object({
    unread: z.enum(['true', 'false']).optional(),
    before: z.iso.datetime().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();

export const PreferencesBody = z
  .object({ email: z.partialRecord(z.enum(NOTIFICATION_CATEGORIES), z.boolean()) })
  .strict();

const typeKey = z.enum(/** @type {[string, ...string[]]} */ (Object.keys(NOTIFICATION_TYPES)));
export const TemplateKeyParams = z.object({ key: typeKey }).strict();

/** A company's wording for one notification: only that type's placeholders, plain text. */
export const TemplateBody = z
  .object({
    title: z.string().trim().min(3).max(150),
    email: z.string().trim().min(3).max(1000),
  })
  .strict();

/** Checks placeholders against the type; returns field errors (empty when fine). @param {string} key @param {{ title: string, email: string }} b */
export function templateErrors(key, b) {
  const allowed = new Set(NOTIFICATION_TYPES[key]?.params ?? []);
  /** @type {{ path: string, message: string }[]} */
  const errors = [];
  for (const field of /** @type {const} */ (['title', 'email'])) {
    const bad = placeholdersIn(b[field]).filter((p) => !allowed.has(p));
    if (bad.length)
      errors.push({
        path: `body.${field}`,
        message: `Unknown placeholder ${bad.map((p) => `{{${p}}}`).join(', ')}. You can use: ${[...allowed].map((p) => `{{${p}}}`).join(', ') || 'none'}`,
      });
    if (/<|>/.test(b[field]))
      errors.push({ path: `body.${field}`, message: 'Use plain text only (no < or >)' });
    if (/https?:\/\/|www\./i.test(b[field]))
      errors.push({
        path: `body.${field}`,
        message: 'Links are added by the app; do not include web addresses',
      });
  }
  return errors;
}
