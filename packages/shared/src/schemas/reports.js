// @ts-check
import { z } from 'zod';

const ymd = z.iso.date();
const range = z
  .object({ from: ymd, to: ymd })
  .strict()
  .refine((r) => r.from <= r.to, { message: 'The start must be on or before the end', path: ['to'] })
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 92, {
    message: 'Choose at most 3 months',
    path: ['to'],
  });

/**
 * Exports people can ask for. Each needs reports.export (with two-step verification) plus the module permission,
 * and covers only the people that permission lets the requester see.
 */
export const REPORTS = /** @type {const} */ ({
  employees: {
    label: 'Employee directory',
    permission: 'employee.profile.view',
    params: z.object({ status: z.enum(['ACTIVE', 'ALL']).default('ACTIVE') }).strict(),
  },
  attendance: { label: 'Attendance by day', permission: 'attendance.view', params: range },
  'leave-balances': {
    label: 'Leave balances',
    permission: 'leave.request.view',
    params: z.object({ asOf: ymd }).strict(),
  },
  'work-hours': { label: 'Work sessions by day', permission: 'view_team_work_status', params: range },
});

export const ReportKey = z.enum(/** @type {[string, ...string[]]} */ (Object.keys(REPORTS)));
export const ExportBody = z
  .object({ report: ReportKey, params: z.record(z.string(), z.unknown()).default({}) })
  .strict();
export const AnalyticsQuery = z
  .object({ months: z.coerce.number().int().min(3).max(24).default(12) })
  .strict();
