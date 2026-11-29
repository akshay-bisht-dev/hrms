// @ts-check
import { z } from 'zod';
import { withoutEmpty } from '@hrms/backend/config/env.js';

const Schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//),
  REDIS_QUEUE_URL: z
    .string()
    .regex(/^rediss?:\/\//)
    .optional(),
  DATABASE_URL: z.string().regex(/^mysql:\/\//),
  SMTP_URL: z
    .string()
    .regex(/^smtps?:\/\//)
    .default('smtp://127.0.0.1:1025'),
  /** Links in notification emails point here. */
  APP_URL: z.url().default('http://localhost:5173'),
  EMAIL_FROM: z.string().min(3).default('Workforce HRMS <no-reply@hrms.local>'),
  WORKER_NOTIFICATIONS_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  AWS_REGION: z.string().min(1).default('ap-south-1'),
  S3_ENDPOINT: z.url().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET_DOCUMENTS: z.string().min(3).default('hrms-documents'),
  S3_BUCKET_REPORTS: z.string().min(3).default('hrms-reports'),
  S3_BUCKET_SCREENSHOTS: z.string().min(3).default('hrms-screenshots'),
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_(test|live)_/)
    .optional(),
  BILLING_GRACE_DAYS: z.coerce.number().int().min(0).max(60).default(14),
  DATA_ENCRYPTION_KEY: z.string().optional(),
  WORKER_FILES_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
  WORKER_IMPORTS_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(1),
  WORKER_SYSTEM_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),
  WORKER_WORK_SESSIONS_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  WORKER_SCREENSHOTS_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(25000),
});

/** @param {Record<string, string | undefined>} source */
export function loadWorkerConfig(source) {
  const r = Schema.safeParse(withoutEmpty(source));
  if (!r.success) {
    throw new Error(
      'Invalid worker configuration:\n' +
        r.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n'),
    );
  }
  return Object.freeze({ ...r.data, queueRedisUrl: r.data.REDIS_QUEUE_URL ?? r.data.REDIS_URL });
}
