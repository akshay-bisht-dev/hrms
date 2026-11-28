// @ts-check
import { z } from 'zod';
import { DSR_TYPES } from '../privacy.js';

const details = z.string().trim().max(2000).optional();
export const SelfRequestBody = z.object({ type: z.enum(DSR_TYPES), details }).strict();
export const RecordRequestBody = z
  .object({
    type: z.enum(DSR_TYPES),
    employeeId: z.uuid().optional(),
    requesterEmail: z.email().max(254),
    receivedOn: z.iso.date().optional(),
    details,
  })
  .strict();
export const PrivacyListQuery = z
  .object({ status: z.enum(['RECEIVED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED']).optional() })
  .strict();
export const CloseBody = z
  .object({
    outcome: z.enum(['FULFILLED', 'PARTIALLY_FULFILLED', 'REFUSED']),
    note: z.string().trim().min(5).max(2000),
  })
  .strict();
