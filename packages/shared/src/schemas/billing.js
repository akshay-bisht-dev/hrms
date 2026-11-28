// @ts-check
import { z } from 'zod';

export const CheckoutBody = z
  .object({
    planCode: z.string().trim().min(1).max(40),
    interval: z.enum(['MONTH', 'YEAR']).default('MONTH'),
    currency: z
      .string()
      .regex(/^[A-Za-z]{3}$/)
      .optional(),
  })
  .strict();
