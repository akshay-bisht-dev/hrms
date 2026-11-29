// @ts-check
/**
 * Reports and exports (XC-03). An export is asked for in the app, built by the worker into private storage,
 * and downloaded through 60-second links by the person who asked for it only. Every file says who exported it,
 * when, and from which company, and every download is logged. Files are deleted after 7 days.
 * Exports cover only the people the requester's module permission lets them see, fixed when they ask.
 */
import { createHash } from 'node:crypto';
import { newId } from '@hrms/shared/ids';
import { REPORTS } from '@hrms/shared/schemas/reports';
import { D } from '@hrms/payroll/money';
import { audit } from '../../lib/audit.js';
import { currentContext } from '../../lib/context.js';
import { db, platformDb } from '../../lib/db.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { notify } from '../../lib/notify.js';
import { dateToYmd, ymdToDate } from '../../lib/time.js';
import { employeeScope } from '../employees/scope.js';

const ctx = () => /** @type {any} */ (currentContext());
export const EXPORT_TTL_DAYS = 7;
const MAX_ROWS = 200_000;
const fullName = (/** @type {any} */ e) => [e.firstName, e.lastName].filter(Boolean).join(' ');

/**
 * One CSV cell: quoted when needed, and text that a spreadsheet would run as a formula is prefixed with '
 * (CSV injection, OWASP).
 * @param {unknown} v
 */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
/** @param {string[]} header @param {unknown[][]} rows @param {string} watermark */
export const toCsv = (header, rows, watermark) =>
  `\uFEFF${[[watermark], header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** @param {Date} d */
const iso = (d) => (d ? d.toISOString() : '');
const hours = (/** @type {number} */ sec) => new D(sec).dividedBy(3600).toFixed(2);

/** Row builders; each gets the people filter fixed at request time. */
const BUILDERS = {
  /** @param {any} p @param {object} people */
  async employees(p, people) {
    const rows = await db().employee.findMany({
      where: { AND: [people, p.status === 'ACTIVE' ? { status: { not: 'EXITED' } } : {}], deletedAt: null },
      include: { department: true, designation: true, branch: true, manager: true, legalEntity: true },
      orderBy: { employeeCode: 'asc' },
      take: MAX_ROWS,
    });
    return {
      header: [
        'Employee code',
        'Name',
        'Work email',
        'Status',
        'Legal entity',
        'Branch',
        'Department',
        'Designation',
        'Manager',
        'Work country',
        'Date of joining',
        'Exit date',
      ],
      rows: rows.map((e) => [
        e.employeeCode,
        fullName(e),
        e.workEmail,
        e.status,
        e.legalEntity?.name,
        e.branch?.name,
        e.department?.name,
        e.designation?.title,
        e.manager ? fullName(e.manager) : '',
        e.workCountry,
        dateToYmd(e.dateOfJoining),
        dateToYmd(e.exitDate),
      ]),
    };
  },
  /** @param {any} p @param {object} people */
  async attendance(p, people) {
    const rows = await db().attendanceDay.findMany({
      where: { employee: people, workDate: { gte: ymdToDate(p.from), lte: ymdToDate(p.to) } },
      include: { employee: true },
      orderBy: [{ workDate: 'asc' }, { employee: { employeeCode: 'asc' } }],
      take: MAX_ROWS,
    });
    return {
      header: [
        'Date',
        'Employee code',
        'Name',
        'Status',
        'First in (UTC)',
        'Last out (UTC)',
        'Worked minutes',
        'Break minutes',
        'Late minutes',
        'Early leave minutes',
        'Overtime minutes',
      ],
      rows: rows.map((d) => [
        dateToYmd(d.workDate),
        d.employee.employeeCode,
        fullName(d.employee),
        d.status,
        iso(/** @type {any} */ (d.firstInAt)),
        iso(/** @type {any} */ (d.lastOutAt)),
        d.workedMinutes,
        d.breakMinutes,
        d.lateMinutes,
        d.earlyLeaveMinutes,
        d.overtimeMinutes,
      ]),
    };
  },
  /** @param {any} p @param {object} people */
  async 'leave-balances'(p, people) {
    const [employees, types, sums] = await Promise.all([
      db().employee.findMany({
        where: { AND: [people, { status: { not: 'EXITED' } }] },
        orderBy: { employeeCode: 'asc' },
        take: MAX_ROWS,
      }),
      db().leaveType.findMany({ orderBy: { code: 'asc' } }),
      db().leaveLedgerEntry.groupBy({
        by: ['employeeId', 'leaveTypeId'],
        where: { employee: people, postedOn: { lte: ymdToDate(p.asOf) } },
        _sum: { quantity: true },
      }),
    ]);
    const key = (/** @type {string} */ e, /** @type {string} */ t) => `${e}|${t}`;
    const total = new Map(sums.map((s) => [key(s.employeeId, s.leaveTypeId), s._sum.quantity]));
    return {
      header: ['Employee code', 'Name', ...types.map((t) => `${t.name} (${t.code})`)],
      rows: employees.map((e) => [
        e.employeeCode,
        fullName(e),
        ...types.map((t) => new D(String(total.get(key(e.id, t.id)) ?? 0)).toFixed(2)),
      ]),
    };
  },
  /** @param {any} p @param {object} people */
  async 'work-hours'(p, people) {
    const rows = await db().workSession.findMany({
      where: { employee: people, workDate: { gte: ymdToDate(p.from), lte: ymdToDate(p.to) } },
      include: { employee: true, workLocation: true },
      orderBy: [{ workDate: 'asc' }, { startedAt: 'asc' }],
      take: MAX_ROWS,
    });
    return {
      header: [
        'Date',
        'Employee code',
        'Name',
        'Location',
        'Status',
        'Started (UTC)',
        'Ended (UTC)',
        'Worked hours',
        'Break hours',
        'Idle hours',
        'Disconnected hours',
      ],
      rows: rows.map((s) => [
        dateToYmd(s.workDate),
        s.employee.employeeCode,
        fullName(s.employee),
        s.workLocation?.name,
        s.status,
        iso(s.startedAt),
        iso(/** @type {any} */ (s.endedAt)),
        hours(s.workedSec),
        hours(s.breakSec),
        hours(s.idleSec),
        hours(s.disconnectedSec),
      ]),
    };
  },
};

/**
 * @param {{ queues?: { reports?: { add: Function } }, files?: ReturnType<typeof import('../../lib/storage.js').storage>,
 *           bucket: string, now?: () => Date }} deps
 */
export function createReportsService({ queues, files, bucket, now = () => new Date() }) {
  const dto = (/** @type {any} */ r) => ({
    id: r.id,
    report: r.reportKey,
    label: REPORTS[/** @type {keyof typeof REPORTS} */ (r.reportKey)]?.label ?? r.reportKey,
    params: r.params?.input ?? {},
    status: r.status,
    rowCount: r.rowCount,
    bytes: r.bytes,
    error: r.error,
    createdAt: r.createdAt,
    finishedAt: r.finishedAt,
    expiresAt: r.expiresAt,
  });

  const service = {
    /** What the caller can export. */
    catalog() {
      const perms = ctx().permissions;
      return Object.entries(REPORTS).map(([key, r]) => ({
        key,
        label: r.label,
        available: Boolean(perms?.has('reports.export') && perms?.has(r.permission)),
      }));
    },

    /** Queue an export. @param {{ report: string, params: Record<string, unknown> }} b */
    async request(b) {
      const def = REPORTS[/** @type {keyof typeof REPORTS} */ (b.report)];
      if (!ctx().permissions?.has(def.permission))
        throw new ForbiddenError('forbidden', 'You do not have access to this information');
      const parsed = def.params.safeParse(b.params);
      if (!parsed.success)
        throw new ValidationError(
          parsed.error.issues.map((i) => ({
            path: ['body', 'params', ...i.path].join('.'),
            message: i.message,
          })),
        );
      const running = await db().reportExport.count({
        where: { requestedBy: ctx().userId, status: { in: ['QUEUED', 'RUNNING'] } },
      });
      if (running >= 3) throw new ConflictError('too_many_exports', 'Wait for your other exports to finish');
      // The people this person may see right now; the worker uses exactly this.
      const people = await employeeScope(def.permission);
      const id = newId();
      await db().reportExport.create({
        data: { id, requestedBy: ctx().userId, reportKey: b.report, params: { input: parsed.data, people } },
      });
      await audit(db(), {
        action: 'report.export_requested',
        entityType: 'ReportExport',
        entityId: id,
        changes: { report: b.report, params: parsed.data },
      });
      await queues?.reports?.add(
        'report-export',
        { tenantId: ctx().tenantId, exportId: id },
        { jobId: `report-${id}` },
      );
      return dto(await db().reportExport.findUnique({ where: { id } }));
    },

    /** The caller's own exports (others' exports are never listed). */
    async mine() {
      const rows = await db().reportExport.findMany({
        where: { requestedBy: ctx().userId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return rows.map(dto);
    },

    /** A 60-second download link, for the requester only; logged. @param {string} id */
    async download(id) {
      const r = await db().reportExport.findUnique({ where: { id } });
      if (!r || r.requestedBy !== ctx().userId) throw new NotFoundError();
      if (r.status !== 'READY' || !r.storageKey || (r.expiresAt && r.expiresAt < now()))
        throw new ConflictError(
          'not_ready',
          r.status === 'EXPIRED' ? 'This export has expired' : 'This export is not ready',
        );
      if (!files) throw new ConflictError('storage_unavailable', 'File storage is not configured');
      await audit(db(), {
        action: 'report.downloaded',
        entityType: 'ReportExport',
        entityId: id,
        changes: { report: r.reportKey },
      });
      const name = `${r.reportKey}-${dateToYmd(r.createdAt)}.csv`;
      return {
        url: await files.downloadUrl(bucket, /** @type {string} */ (r.storageKey), name),
        expiresInSec: 60,
      };
    },

    /** Worker: build one export. @param {string} id */
    async build(id) {
      const r = await db().reportExport.findUnique({ where: { id } });
      if (!r || r.status !== 'QUEUED') return { skipped: true };
      await db().reportExport.update({ where: { id }, data: { status: 'RUNNING' } });
      const label = REPORTS[/** @type {keyof typeof REPORTS} */ (r.reportKey)]?.label ?? r.reportKey;
      try {
        const p = /** @type {any} */ (r.params);
        const builder = /** @type {any} */ (BUILDERS)[r.reportKey];
        if (!builder) throw new Error('Unknown report');
        const out = await builder(p.input, p.people);
        const [user, tenant] = await Promise.all([
          platformDb().user.findUnique({
            where: { id: r.requestedBy },
            select: { displayName: true, email: true },
          }),
          platformDb().tenant.findUnique({ where: { id: ctx().tenantId }, select: { name: true } }),
        ]);
        const t = now();
        const watermark = `${label} · ${tenant?.name ?? ''} · exported by ${user?.displayName ?? ''} <${user?.email ?? ''}> at ${t.toISOString()} · export ${id} · confidential`;
        const body = Buffer.from(toCsv(out.header, out.rows, watermark), 'utf8');
        const key = `tenant/${ctx().tenantId}/exports/${id}.csv`;
        if (!files) throw new Error('File storage is not configured');
        await files.put(bucket, key, body, 'text/csv; charset=utf-8');
        await db().reportExport.update({
          where: { id },
          data: {
            status: 'READY',
            rowCount: out.rows.length,
            storageKey: key,
            bytes: body.length,
            sha256: createHash('sha256').update(body).digest('hex'),
            finishedAt: t,
            expiresAt: new Date(t.getTime() + EXPORT_TTL_DAYS * 86_400_000),
          },
        });
        await notify({ type: 'report.ready', toUsers: [r.requestedBy], params: { report: label } });
        return { rows: out.rows.length };
      } catch (err) {
        await db().reportExport.update({
          where: { id },
          data: {
            status: 'FAILED',
            error: String(/** @type {any} */ (err)?.message ?? err).slice(0, 300),
            finishedAt: now(),
          },
        });
        await notify({ type: 'report.failed', toUsers: [r.requestedBy], params: { report: label } });
        throw err;
      }
    },

    /**
     * Company figures for the people the caller may see with reports.view: headcount over time, joiners and
     * leavers, attrition, headcount by department, attendance mix (30 days) and leave taken by type (90 days).
     * Counts only; no names.
     * @param {{ months: number }} q
     */
    async analytics(q) {
      const people = await employeeScope('reports.view');
      const t = now();
      const employees = await db().employee.findMany({
        where: { AND: [people, { deletedAt: null }] },
        select: { dateOfJoining: true, exitDate: true, status: true, department: { select: { name: true } } },
      });
      /** @type {{ month: string, headcount: number, joiners: number, leavers: number }[]} */
      const series = [];
      for (let i = q.months - 1; i >= 0; i--) {
        const start = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - i, 1));
        const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
        const within = (/** @type {Date | null} */ d) => Boolean(d && d >= start && d <= end);
        series.push({
          month: start.toISOString().slice(0, 7),
          headcount: employees.filter((e) => e.dateOfJoining <= end && (!e.exitDate || e.exitDate > end))
            .length,
          joiners: employees.filter((e) => within(e.dateOfJoining)).length,
          leavers: employees.filter((e) => within(e.exitDate)).length,
        });
      }
      const leavers = series.reduce((n, m) => n + m.leavers, 0);
      const avg = series.reduce((n, m) => n + m.headcount, 0) / Math.max(series.length, 1);
      const current = employees.filter((e) => e.status !== 'EXITED');
      /** @type {Record<string, number>} */
      const byDept = {};
      for (const e of current)
        byDept[e.department?.name ?? 'No department'] =
          (byDept[e.department?.name ?? 'No department'] ?? 0) + 1;
      const since30 = new Date(t.getTime() - 30 * 86_400_000);
      const since90 = new Date(t.getTime() - 90 * 86_400_000);
      const [attendance, leave, types] = await Promise.all([
        db().attendanceDay.groupBy({
          by: ['status'],
          where: { employee: people, workDate: { gte: since30, lte: t } },
          _count: { _all: true },
        }),
        db().leaveLedgerEntry.groupBy({
          by: ['leaveTypeId'],
          where: { employee: people, entryType: 'CONSUMPTION', postedOn: { gte: since90, lte: t } },
          _sum: { quantity: true },
        }),
        db().leaveType.findMany({ select: { id: true, name: true } }),
      ]);
      const typeName = new Map(types.map((x) => [x.id, x.name]));
      return {
        asOf: t.toISOString(),
        headcount: current.length,
        series,
        // Leavers in the period divided by the average headcount, as a percentage (one decimal).
        attritionPct: avg ? new D(leavers).dividedBy(avg).times(100).toFixed(1) : '0.0',
        byDepartment: Object.entries(byDept)
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count),
        attendance30d: Object.fromEntries(attendance.map((a) => [a.status, a._count._all])),
        leaveDays90d: leave
          .map((l) => ({
            leaveType: typeName.get(l.leaveTypeId) ?? '—',
            days: new D(String(l._sum.quantity ?? 0)).negated().toFixed(2),
          }))
          .sort((a, b) => Number(b.days) - Number(a.days)),
      };
    },

    /** Worker: delete expired files, keep the record. */
    async expire() {
      const rows = await db().reportExport.findMany({
        where: { status: 'READY', expiresAt: { lt: now() } },
        take: 500,
      });
      for (const r of rows) {
        if (r.storageKey && files) await files.remove(bucket, r.storageKey).catch(() => {});
        await db().reportExport.update({
          where: { id: r.id },
          data: { status: 'EXPIRED', storageKey: null },
        });
      }
      return { expired: rows.length };
    },
  };
  return service;
}
