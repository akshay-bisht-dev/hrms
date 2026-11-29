// @ts-check
/**
 * Data-subject requests (GLB-17): people ask for access, a copy, correction, erasure, objection or restriction;
 * the company records requests received by other channels. Each has a regime and a due date. Handlers need
 * privacy.requests.manage (with two-step verification) for the person, and never handle their own request.
 *
 * Erasure anonymises a person who has left: profile details, contacts, bank details, documents and screenshots
 * go; records the law requires the company to keep (payroll and tax records, the time and leave records pay was
 * calculated from, and the audit log) are kept under a legal hold and named in the outcome.
 */
import { createHash } from 'node:crypto';
import { newId } from '@hrms/shared/ids';
import { REGIMES, REGIMES_LEGALLY_REVIEWED, regimeFor } from '@hrms/shared/privacy';
import { audit } from '../../lib/audit.js';
import { currentContext } from '../../lib/context.js';
import { db, platformDb } from '../../lib/db.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { notify } from '../../lib/notify.js';
import { dateToYmd, ymdToDate } from '../../lib/time.js';
import { invalidateAccess } from '../rbac/access.js';
import { employeeScope } from '../employees/scope.js';

const ctx = () => /** @type {any} */ (currentContext());
const PERMISSION = 'privacy.requests.manage';
const ROWS = 5000;
/** Document categories kept under the payroll and tax legal hold. */
const HELD_DOCUMENTS = new Set(['TAX', 'PAYROLL', 'TAX_PROOF']);
/** Kept by law after erasure (shown to the person in the outcome). */
export const LEGAL_HOLDS = [
  'Payroll results and payslips (tax and wage-record retention)',
  'Attendance, leave and work-time records used to calculate pay',
  'Tax documents and declarations',
  'The audit log (security and accountability)',
];

/** Removes internal keys, ciphertext, storage paths and hashes; turns decimals and big numbers into strings. */
export function sanitize(/** @type {any} */ v) {
  if (v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.map(sanitize);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object' && typeof v.toFixed === 'function' && 'd' in v) return v.toString(); // Decimal
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return undefined;
  if (typeof v === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (
        /^tenantId$|Enc$|Index$|^s3Key$|^thumbKey$|^storageKey$|^sha256$|[Hh]ash$|^secret|^password/.test(k)
      )
        continue;
      const y = sanitize(x);
      if (y !== undefined) out[k] = y;
    }
    return out;
  }
  return v;
}

/**
 * @param {{ files?: any, bucket: string, documentsBucket: string, screenshots?: { eraseAllFor: Function }, redis?: any, now?: () => Date }} deps
 *   `bucket` holds exports (reports bucket); `documentsBucket` holds employee documents.
 */
export function createPrivacyService({
  files,
  bucket,
  documentsBucket,
  screenshots,
  redis,
  now = () => new Date(),
}) {
  const dto = (/** @type {any} */ r) => ({
    id: r.id,
    type: r.type,
    regime: r.regime,
    regimeLabel: REGIMES[/** @type {keyof typeof REGIMES} */ (r.regime)]?.label ?? r.regime,
    status: r.status,
    employeeId: r.employeeId,
    employeeName: r.employee ? [r.employee.firstName, r.employee.lastName].filter(Boolean).join(' ') : null,
    requesterEmail: r.requesterEmail,
    details: r.details,
    dueAt: r.dueAt,
    overdue: !['COMPLETED', 'REJECTED'].includes(r.status) && r.dueAt < now(),
    outcome: r.outcome,
    decisionNote: r.decisionNote,
    hasExport: Boolean(r.exportId),
    createdAt: r.createdAt,
    closedAt: r.closedAt,
    selfService: Boolean(r.subjectUserId),
  });

  /** Users who handle privacy requests in this company. */
  async function handlers() {
    const grants = await db().rolePermission.findMany({
      where: { permissionCode: PERMISSION },
      select: { roleId: true },
    });
    const members = await db().tenantMembership.findMany({
      where: { status: 'ACTIVE', membershipRoles: { some: { roleId: { in: grants.map((g) => g.roleId) } } } },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  }

  /** Request in the caller's scope as a handler, or 404. The caller is never the subject. @param {string} id */
  async function asHandler(id) {
    const r = await db().dataSubjectRequest.findUnique({ where: { id }, include: { employee: true } });
    if (!r) throw new NotFoundError();
    const c = ctx();
    if (!c.permissions?.has(PERMISSION)) throw new NotFoundError();
    if (r.employeeId) {
      const scope = await employeeScope(PERMISSION);
      if (!(await db().employee.count({ where: { AND: [{ id: r.employeeId }, scope] } })))
        throw new NotFoundError();
    } else if (c.permissions.get(PERMISSION) !== 'COMPANY') throw new NotFoundError();
    if ((r.subjectUserId && r.subjectUserId === c.userId) || (r.employeeId && r.employeeId === c.employeeId))
      throw new ForbiddenError('own_request', 'Someone else must handle your own privacy request');
    return r;
  }

  /** @param {{ type: string, details?: string, employeeId?: string | null, requesterEmail: string, subjectUserId?: string | null, receivedAt: Date }} r */
  async function create(r) {
    const emp = r.employeeId ? await db().employee.findUnique({ where: { id: r.employeeId } }) : null;
    const tenant = await platformDb().tenant.findUnique({
      where: { id: ctx().tenantId },
      select: { countryCode: true },
    });
    const regime = regimeFor(emp?.workCountry ?? tenant?.countryCode);
    const dueAt = new Date(r.receivedAt.getTime() + REGIMES[regime].days * 86_400_000);
    const id = newId();
    await db().dataSubjectRequest.create({
      data: {
        id,
        employeeId: emp?.id ?? null,
        requesterEmail: r.requesterEmail,
        type: /** @type {any} */ (r.type),
        regime,
        dueAt,
        details: r.details ?? null,
        subjectUserId: r.subjectUserId ?? null,
        createdBy: ctx().userId,
      },
    });
    await audit(db(), {
      action: 'privacy.request_received',
      entityType: 'DataSubjectRequest',
      entityId: id,
      changes: { type: r.type, regime, dueAt: dueAt.toISOString(), selfService: Boolean(r.subjectUserId) },
    });
    await notify({
      type: 'privacy.request_received',
      toUsers: await handlers(),
      params: { type: r.type.toLowerCase(), due: /** @type {string} */ (dateToYmd(dueAt)) },
    });
    return dto(await db().dataSubjectRequest.findUnique({ where: { id }, include: { employee: true } }));
  }

  /** Everything the company holds about a person, as one JSON document. @param {string} employeeId */
  async function bundle(employeeId) {
    const e = { employeeId };
    const take = ROWS;
    const [
      employee,
      history,
      contacts,
      bank,
      documents,
      attendance,
      leave,
      ledger,
      sessions,
      timesheets,
      reports,
      payslips,
      shots,
      devices,
      requests,
    ] = await Promise.all([
      db().employee.findUnique({
        where: { id: employeeId },
        include: { department: true, designation: true, branch: true, legalEntity: true },
      }),
      db().employmentRecord.findMany({ where: e, take }),
      db().emergencyContact.findMany({ where: e, take }),
      db().employeeBankAccount.findMany({ where: e, take }),
      db().employeeDocument.findMany({ where: { ...e, deletedAt: null }, take }),
      db().attendanceDay.findMany({ where: e, orderBy: { workDate: 'desc' }, take }),
      db().leaveRequest.findMany({ where: e, orderBy: { fromDate: 'desc' }, take }),
      db().leaveLedgerEntry.findMany({ where: e, orderBy: { postedOn: 'desc' }, take }),
      db().workSession.findMany({ where: e, orderBy: { workDate: 'desc' }, take }),
      db().timesheetApproval.findMany({ where: e, take }),
      db().dailyWorkReport.findMany({ where: e, take }),
      db().payslip.findMany({
        where: { runEmployee: { employeeId } },
        include: {
          runEmployee: {
            select: {
              gross: true,
              deductions: true,
              net: true,
              run: { select: { period: { select: { startDate: true, payDate: true } } } },
            },
          },
        },
        take,
      }),
      db().screenshotRecord.findMany({ where: e, include: { screenshotAccessLogs: true }, take }),
      db().monitoredDevice.findMany({ where: e, take }),
      db().dataSubjectRequest.findMany({ where: e, take }),
    ]);
    return sanitize({
      about:
        'Personal data held about you by your employer in Workforce HRMS. Screenshot images and files are listed, not included; ask your employer for copies of specific files.',
      generatedAt: now(),
      profile: employee ? { ...employee, nationalIdOnFile: Boolean(employee.nationalIdEnc) } : null,
      employmentHistory: history,
      emergencyContacts: contacts,
      bankAccounts: bank.map((b) => ({ ...b, accountNumber: `•••• ${b.accountNumberLast4}` })),
      documents,
      attendance,
      leaveRequests: leave,
      leaveLedger: ledger,
      workSessions: sessions,
      timesheets,
      dailyReports: reports,
      payslips,
      screenshots: shots,
      devices,
      privacyRequests: requests,
    });
  }

  const service = {
    regimes: () => ({ regimes: REGIMES, legallyReviewed: REGIMES_LEGALLY_REVIEWED }),

    /** A person asks for themselves. @param {{ type: string, details?: string }} b */
    async createOwn(b) {
      const open = await db().dataSubjectRequest.count({
        where: { subjectUserId: ctx().userId, status: { in: ['RECEIVED', 'IN_PROGRESS'] } },
      });
      if (open >= 3)
        throw new ConflictError(
          'too_many_open',
          'You already have 3 open requests. Wait for one to be answered.',
        );
      const user = await platformDb().user.findUnique({
        where: { id: ctx().userId },
        select: { email: true },
      });
      return create({
        ...b,
        employeeId: ctx().employeeId ?? null,
        requesterEmail: user?.email ?? '',
        subjectUserId: ctx().userId,
        receivedAt: now(),
      });
    },

    async mine() {
      const rows = await db().dataSubjectRequest.findMany({
        where: { subjectUserId: ctx().userId },
        include: { employee: true },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map(dto);
    },

    /** HR records a request received by email, letter or phone. @param {any} b */
    async record(b) {
      if (b.employeeId) {
        const scope = await employeeScope(PERMISSION);
        if (!(await db().employee.count({ where: { AND: [{ id: b.employeeId }, scope] } })))
          throw new ValidationError([
            { path: 'body.employeeId', message: 'Choose someone you handle requests for' },
          ]);
      }
      const received = b.receivedOn ? ymdToDate(b.receivedOn) : now();
      if (received > now())
        throw new ValidationError([{ path: 'body.receivedOn', message: 'Cannot be in the future' }]);
      return create({ ...b, receivedAt: received });
    },

    /** Requests the caller handles. @param {{ status?: string }} q */
    async list(q) {
      const c = ctx();
      const scope = await employeeScope(PERMISSION);
      const rows = await db().dataSubjectRequest.findMany({
        where: {
          ...(q.status ? { status: /** @type {any} */ (q.status) } : {}),
          // Company-wide handlers see every request, including ones not linked to an employee record. (Not as
          // an OR with { employee: {} }: Prisma matches nothing for an empty relation filter inside OR.)
          ...(c.permissions.get(PERMISSION) === 'COMPANY' ? {} : { employee: scope }),
        },
        include: { employee: true },
        orderBy: { dueAt: 'asc' },
        take: 500,
      });
      return rows
        .filter((r) => r.subjectUserId !== c.userId && !(c.employeeId && r.employeeId === c.employeeId))
        .map(dto);
    },

    /** @param {string} id */
    async get(id) {
      const r = await db().dataSubjectRequest.findUnique({ where: { id }, include: { employee: true } });
      if (r && r.subjectUserId === ctx().userId) return dto(r);
      return dto(await asHandler(id));
    },

    /** @param {string} id */
    async start(id) {
      const r = await asHandler(id);
      if (r.status !== 'RECEIVED')
        throw new ConflictError('wrong_status', 'This request is already being handled or closed');
      await db().dataSubjectRequest.update({
        where: { id },
        data: { status: 'IN_PROGRESS', handledBy: ctx().userId },
      });
      await audit(db(), {
        action: 'privacy.request_started',
        entityType: 'DataSubjectRequest',
        entityId: id,
      });
      return service.get(id);
    },

    /** Access and portability: builds the person's data as JSON (machine-readable). @param {string} id */
    async buildExport(id) {
      const r = await asHandler(id);
      if (!['ACCESS', 'PORTABILITY'].includes(r.type))
        throw new ConflictError('wrong_type', 'Only access and copy requests produce an export');
      if (r.status !== 'IN_PROGRESS')
        throw new ConflictError('wrong_status', 'Start handling the request first');
      if (!r.employeeId) throw new ConflictError('no_employee', 'Link the request to a person first');
      if (!files) throw new ConflictError('storage_unavailable', 'File storage is not configured');
      const body = Buffer.from(JSON.stringify(await bundle(r.employeeId), null, 2), 'utf8');
      const exportId = newId();
      const key = `tenant/${ctx().tenantId}/privacy/${id}/${exportId}.json`;
      await files.put(bucket, key, body, 'application/json');
      const t = now();
      await db().reportExport.create({
        data: {
          id: exportId,
          requestedBy: r.subjectUserId ?? ctx().userId,
          reportKey: 'privacy-bundle',
          params: { requestId: id },
          status: 'READY',
          rowCount: null,
          storageKey: key,
          bytes: body.length,
          sha256: createHash('sha256').update(body).digest('hex'),
          finishedAt: t,
          expiresAt: new Date(t.getTime() + 30 * 86_400_000),
        },
      });
      await db().dataSubjectRequest.update({ where: { id }, data: { exportId } });
      await audit(db(), {
        action: 'privacy.export_built',
        entityType: 'DataSubjectRequest',
        entityId: id,
        changes: { bytes: body.length },
      });
      return { ...(await service.get(id)), bytes: body.length };
    },

    /** The person (or the handler) downloads the export through a 60-second link. @param {string} id */
    async downloadExport(id) {
      const r = await db().dataSubjectRequest.findUnique({ where: { id }, include: { employee: true } });
      if (!r) throw new NotFoundError();
      if (r.subjectUserId !== ctx().userId) await asHandler(id);
      const ex = r.exportId ? await db().reportExport.findUnique({ where: { id: r.exportId } }) : null;
      if (!ex || ex.status !== 'READY' || !ex.storageKey || (ex.expiresAt && ex.expiresAt < now()))
        throw new ConflictError('not_ready', 'There is no export to download');
      await audit(db(), {
        action: 'privacy.export_downloaded',
        entityType: 'DataSubjectRequest',
        entityId: id,
      });
      return {
        url: await files.downloadUrl(bucket, ex.storageKey, `my-data-${dateToYmd(ex.createdAt)}.json`),
        expiresInSec: 60,
      };
    },

    /** What erasure would remove and what the law makes the company keep. @param {string} id */
    async erasurePlan(id) {
      const r = await asHandler(id);
      if (r.type !== 'ERASURE') throw new ConflictError('wrong_type', 'This is not an erasure request');
      if (!r.employeeId) throw new ConflictError('no_employee', 'Link the request to a person first');
      const e = { employeeId: r.employeeId };
      const [contacts, bank, documents, held, shots] = await Promise.all([
        db().emergencyContact.count({ where: e }),
        db().employeeBankAccount.count({ where: e }),
        db().employeeDocument.findMany({ where: { ...e, deletedAt: null }, select: { category: true } }),
        db().payrollRunEmployee.count({ where: e }),
        db().screenshotRecord.count({ where: { ...e, status: { not: 'DELETED' } } }),
      ]);
      const emp = /** @type {any} */ (r.employee);
      return {
        allowed: emp?.status === 'EXITED',
        reason:
          emp?.status === 'EXITED'
            ? null
            : 'People still employed cannot be erased; correct or restrict their data instead.',
        removes: {
          profileDetails: true,
          emergencyContacts: contacts,
          bankAccounts: bank,
          documents: documents.filter((d) => !HELD_DOCUMENTS.has(d.category)).length,
          screenshots: shots,
        },
        keeps: {
          payrollResults: held,
          documents: documents.filter((d) => HELD_DOCUMENTS.has(d.category)).length,
          legalHolds: LEGAL_HOLDS,
        },
      };
    },

    /** Anonymises a person who has left. Irreversible; audited. @param {string} id */
    async erase(id) {
      const r = await asHandler(id);
      if (r.status !== 'IN_PROGRESS')
        throw new ConflictError('wrong_status', 'Start handling the request first');
      const plan = await service.erasurePlan(id);
      if (!plan.allowed) throw new ConflictError('still_employed', /** @type {string} */ (plan.reason));
      const employeeId = /** @type {string} */ (r.employeeId);
      const emp = /** @type {any} */ (r.employee);
      const docs = await db().employeeDocument.findMany({ where: { employeeId, deletedAt: null } });
      const removable = docs.filter((d) => !HELD_DOCUMENTS.has(d.category));
      for (const d of removable)
        await files?.remove(documentsBucket, d.s3Key).catch(() => {
          /* already gone */
        });
      const shots = (await screenshots?.eraseAllFor(employeeId, 'PRIVACY_ERASURE')) ?? 0;
      // Copies made for earlier access requests go too.
      const earlier = await db().dataSubjectRequest.findMany({
        where: { employeeId, exportId: { not: null } },
        select: { exportId: true },
      });
      const copies = await db().reportExport.findMany({
        where: {
          id: { in: earlier.map((e) => /** @type {string} */ (e.exportId)) },
          storageKey: { not: null },
        },
      });
      for (const c of copies) {
        await files?.remove(bucket, /** @type {string} */ (c.storageKey)).catch(() => {
          /* already gone */
        });
        await db().reportExport.update({
          where: { id: c.id },
          data: { status: 'EXPIRED', storageKey: null },
        });
      }
      const members = await db().tenantMembership.findMany({ where: { employeeId } });
      await db().$transaction(async (/** @type {any} */ tx) => {
        await tx.emergencyContact.deleteMany({ where: { employeeId } });
        await tx.employeeBankAccount.deleteMany({ where: { employeeId } });
        await tx.employeeDocument.updateMany({
          where: { id: { in: removable.map((d) => d.id) } },
          data: { deletedAt: now(), fileName: 'erased', s3Key: 'erased' },
        });
        await tx.employee.update({
          where: { id: employeeId },
          data: {
            firstName: 'Former employee',
            middleName: null,
            lastName: emp.employeeCode,
            preferredName: null,
            workEmail: null,
            personalEmail: null,
            phone: null,
            dateOfBirth: null,
            gender: null,
            nationality: null,
            nationalIdType: null,
            nationalIdEnc: null,
            nationalIdIndex: null,
          },
        });
        for (const m of members) {
          await tx.tenantMembership.update({
            where: { id: m.id },
            data: { status: 'REMOVED', employeeId: null },
          });
          await tx.notification.deleteMany({ where: { recipientUserId: m.userId } });
          await tx.notificationPreference.deleteMany({ where: { userId: m.userId } });
        }
        await audit(tx, {
          action: 'privacy.erased',
          entityType: 'Employee',
          entityId: employeeId,
          changes: {
            requestId: id,
            documents: removable.length,
            screenshots: shots,
            copies: copies.length,
            held: plan.keeps,
          },
        });
      });
      // Sign-ins linked to the person lose access at once.
      if (redis) for (const m of members) await invalidateAccess(redis, ctx().tenantId, m.userId);
      return { erased: true, documents: removable.length, screenshots: shots, keeps: plan.keeps };
    },

    /** Closes a request with an outcome the person can read. @param {string} id @param {{ outcome: string, note: string }} b */
    async close(id, b) {
      const r = await asHandler(id);
      if (!['RECEIVED', 'IN_PROGRESS'].includes(r.status))
        throw new ConflictError('wrong_status', 'This request is already closed');
      if (b.outcome !== 'REFUSED' && ['ACCESS', 'PORTABILITY'].includes(r.type) && !r.exportId)
        throw new ConflictError(
          'export_missing',
          'Build the export before closing an access request as fulfilled',
        );
      const status = b.outcome === 'REFUSED' ? 'REJECTED' : 'COMPLETED';
      await db().dataSubjectRequest.update({
        where: { id },
        data: { status, outcome: b.outcome, decisionNote: b.note, closedAt: now(), handledBy: ctx().userId },
      });
      await audit(db(), {
        action: 'privacy.request_closed',
        entityType: 'DataSubjectRequest',
        entityId: id,
        changes: { outcome: b.outcome },
      });
      if (r.subjectUserId)
        await notify({
          type: 'privacy.request_closed',
          toUsers: [r.subjectUserId],
          params: { type: r.type.toLowerCase(), outcome: b.outcome.toLowerCase().replaceAll('_', ' ') },
        });
      return service.get(id);
    },
  };
  return service;
}
