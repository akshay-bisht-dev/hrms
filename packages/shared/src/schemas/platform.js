// @ts-check
import { z } from 'zod';
import { patchOf } from './patch.js';

export const PlatformLoginBody = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(200),
    code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  })
  .strict();
export const TenantQuery = z
  .object({
    q: z.string().trim().max(100).optional(),
    status: z.enum(['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED']).optional(),
  })
  .strict();
export const ReasonBody = z.object({ reason: z.string().trim().min(5).max(200) }).strict();
export const ReactivateBody = ReasonBody.extend({
  trialDays: z.number().int().min(1).max(60).default(7),
}).strict();
export const ExtendTrialBody = ReasonBody.extend({ days: z.number().int().min(1).max(60) }).strict();
const PlanShape = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]{2,40}$/),
    name: z.string().trim().min(1).max(120),
    isPublic: z.boolean().default(true),
    maxEmployees: z.number().int().min(1).max(1_000_000).nullable().default(null),
    screenshotRetentionMaxDays: z.number().int().min(7).max(90).default(30),
    features: z
      .object({ modules: z.array(z.string().max(40)).max(30), monitoringAddon: z.boolean() })
      .strict(),
  })
  .strict();
export const PlanBody = PlanShape;
export const PlanPatch = patchOf(PlanShape.omit({ code: true }));
export const PriceBody = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/),
    interval: z.enum(['MONTH', 'YEAR']),
    unitAmount: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Use an amount like 6 or 6.50'),
  })
  .strict();
