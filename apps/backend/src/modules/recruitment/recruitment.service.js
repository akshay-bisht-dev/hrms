// @ts-check
/**
 * Recruitment (REC-01..04): requisitions approved by someone else, job postings with configurable stages,
 * candidates (deduplicated by email per company), the pipeline, interviews with blind feedback, offers approved
 * by someone other than their author and answered by the candidate through a single-use link, and conversion of
 * the hired candidate into an employee record. Candidate data is kept 12 months after the last decision
 * (24 with talent-pool consent) and then erased.
 */
import { createHash, randomBytes } from 'node:crypto';
import { newId } from '@hrms/shared/ids';
import { FIRST_STAGE, OFFER_STAGE } from '@hrms/shared/schemas/recruitment';
import { audit } from '../../lib/audit.js';
import { Prisma } from '@prisma/client';
import { currentContext, runWithContext } from '../../lib/context.js';
import { db, platformDb } from '../../lib/db.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { notify } from '../../lib/notify.js';
import { dateToYmd, ymdToDate } from '../../lib/time.js';
import { buildOfferLetterPdf } from './offer-letter.js';

const ctx = () => /** @type {any} */ (currentContext());
const APPROVE = 'recruitment.offer.approve';
const RETAIN_MONTHS = 12;
const RETAIN_MONTHS_TALENT_POOL = 24;
const fullName = (/** @type {any} */ p) => [p.firstName, p.lastName].filter(Boolean).join(' ');
const sha256 = (/** @type {string | Uint8Array} */ v) => createHash('sha256').update(v).digest('hex');
const addMonths = (/** @type {Date} */ d, n) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x;
};
const slugify = (/** @type {string} */ s) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'job';
const DEFAULT_PRIVACY_NOTICE =
  'We use the details and resume you send only to consider you for this and similar roles. ' +
  `We keep them for ${RETAIN_MONTHS} months after a decision, or ${RETAIN_MONTHS_TALENT_POOL} months if you agree to stay in our talent pool, ` +
  'and then delete them. You can ask us to see, correct or delete your data at any time.';

/**
 * @param {{ files?: any, bucket: string, queues?: { notifications?: { add: Function }, files?: { add: Function } },
 *           employees?: { create: Function }, appUrl: string, now?: () => Date }} deps
 */
export function createRecruitmentService({
  files,
  bucket,
  queues,
  employees,
  appUrl,
  now = () => new Date(),
}) {
  const holds = (/** @type {string} */ p) => Boolean(ctx().permissions?.has(p));
  const approvers = async () => {
    const grants = await db().rolePermission.findMany({
      where: { permissionCode: APPROVE },
      select: { roleId: true },
    });
    const members = await db().tenantMembership.findMany({
      where: { status: 'ACTIVE', membershipRoles: { some: { roleId: { in: grants.map((g) => g.roleId) } } } },
      select: { userId: true },
    });
    return members.map((m) => m.userId);
  };
  const activity = (/** @type {any} */ client, applicationId, type, extra = {}) =>
    client.applicationActivity.create({
      data: { id: newId(), applicationId, type, actorUserId: ctx().userId ?? null, ...extra },
    });

  // ── Requisitions ──
  const reqDto = (/** @type {any} */ r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    headcount: r.headcount,
    employmentType: r.employmentType,
    location: r.location,
    departmentId: r.departmentId,
    department: r.department?.name ?? null,
    designationId: r.designationId,
    budgetCurrency: r.budgetCurrency,
    budgetMin: r.budgetMin ? r.budgetMin.toFixed(4) : null,
    budgetMax: r.budgetMax ? r.budgetMax.toFixed(4) : null,
    justification: r.justification,
    requestedBy: r.requestedBy,
    mine: r.requestedBy === ctx().userId,
    decidedAt: r.decidedAt,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt,
  });
  async function requisitionOr404(/** @type {string} */ id) {
    const r = await db().jobRequisition.findUnique({ where: { id }, include: { department: true } });
    if (!r) throw new NotFoundError();
    return r;
  }

  // ── Postings ──
  const postingDto = (/** @type {any} */ p, counts = {}) => ({
    id: p.id,
    requisitionId: p.requisitionId,
    title: p.title,
    slug: p.slug,
    description: p.description,
    location: p.location,
    workMode: p.workMode,
    isPublic: p.isPublic,
    status: p.status,
    pipelineStages: p.pipelineStages,
    publishedAt: p.publishedAt,
    closesAt: p.closesAt,
    counts,
  });
  async function postingOr404(/** @type {string} */ id) {
    const p = await db().jobPosting.findUnique({ where: { id }, include: { requisition: true } });
    if (!p) throw new NotFoundError();
    return p;
  }

  // ── Applications ──
  async function applicationOr404(/** @type {string} */ id) {
    const a = await db().jobApplication.findUnique({
      where: { id },
      include: {
        posting: { include: { requisition: { include: { department: true } } } },
        candidate: true,
        offer: true,
      },
    });
    if (!a || a.candidate.deletedAt) throw new NotFoundError();
    return a;
  }
  /** Retention date for a candidate from their applications' decisions and consent. @param {any} client @param {string} candidateId */
  async function refreshRetention(client, candidateId) {
    const c = await client.candidate.findUnique({
      where: { id: candidateId },
      include: { jobApplications: true },
    });
    if (!c) return;
    const active = c.jobApplications.some((a) => a.status === 'ACTIVE');
    const last = c.jobApplications
      .map((a) => a.decidedAt)
      .filter(Boolean)
      .sort((a, b) => b - a)[0];
    const until =
      active || !last
        ? null
        : addMonths(last, c.consentTalentPool ? RETAIN_MONTHS_TALENT_POOL : RETAIN_MONTHS);
    await client.candidate.update({ where: { id: candidateId }, data: { retentionUntil: until } });
  }

  // ── Offers ──
  const offerDto = (/** @type {any} */ o, a = o.application) => ({
    id: o.id,
    applicationId: o.applicationId,
    candidate: a ? fullName(a.candidate) : null,
    role: a?.posting?.title ?? null,
    status: o.status,
    currency: o.currency,
    annualCtc: o.annualCtc.toFixed(4),
    joiningDate: dateToYmd(o.joiningDate),
    expiresOn: dateToYmd(o.expiresAt),
    sentAt: o.sentAt,
    respondedAt: o.respondedAt,
    declineReason: o.declineReason,
    mine: o.createdBy === ctx().userId,
    hasLetter: Boolean(o.letterKey),
    employeeId: o.employeeId,
  });
  const OFFER_INCLUDE = {
    application: { include: { candidate: true, posting: { include: { requisition: true } } } },
  };
  async function offerOr404(/** @type {string} */ id) {
    const o = await db().offer.findUnique({ where: { id }, include: OFFER_INCLUDE });
    if (!o) throw new NotFoundError();
    return o;
  }

  /** The candidate's link has no company context: find the offer's company, then work inside it. @param {string} token @param {(o: any) => Promise<any>} fn */
  async function inOfferCompany(token, fn) {
    if (!/^[A-Za-z0-9_-]{30,60}$/.test(token)) throw new NotFoundError();
    const hit = await platformDb().offer.findFirst({
      where: { responseTokenHash: sha256(token) },
      select: { id: true, tenantId: true },
    });
    if (!hit) throw new NotFoundError();
    return runWithContext(
      { requestId: ctx()?.requestId ?? 'offer-link', tenantId: hit.tenantId },
      async () => {
        const o = await db().offer.findUnique({ where: { id: hit.id }, include: OFFER_INCLUDE });
        if (!o) throw new NotFoundError();
        return fn(o);
      },
    );
  }

  const service = {
    // ── Requisitions ──
    /** @param {{ status?: string }} q */
    async requisitions(q = {}) {
      const rows = await db().jobRequisition.findMany({
        where: q.status ? { status: /** @type {any} */ (q.status) } : {},
        include: { department: true },
        orderBy: { createdAt: 'desc' },
        take: 500,
      });
      return rows.map(reqDto);
    },
    /** @param {any} b */
    async createRequisition(b) {
      const id = newId();
      await db().jobRequisition.create({ data: { id, ...b, requestedBy: ctx().userId } });
      await audit(db(), {
        action: 'recruitment.requisition_created',
        entityType: 'JobRequisition',
        entityId: id,
        changes: { title: b.title },
      });
      return reqDto(await requisitionOr404(id));
    },
    /** @param {string} id @param {any} b */
    async updateRequisition(id, b) {
      const r = await requisitionOr404(id);
      if (!['DRAFT', 'REJECTED'].includes(r.status))
        throw new ConflictError('not_editable', 'Only drafts and rejected requisitions can be changed');
      await db().jobRequisition.update({
        where: { id },
        data: { ...b, ...(r.status === 'REJECTED' ? { status: 'DRAFT' } : {}) },
      });
      return reqDto(await requisitionOr404(id));
    },
    /** @param {string} id */
    async submitRequisition(id) {
      const r = await requisitionOr404(id);
      if (!['DRAFT', 'REJECTED'].includes(r.status))
        throw new ConflictError('wrong_status', 'This requisition was already submitted');
      await db().jobRequisition.update({
        where: { id },
        data: { status: 'PENDING_APPROVAL', decidedBy: null, decidedAt: null, decisionNote: null },
      });
      await audit(db(), {
        action: 'recruitment.requisition_submitted',
        entityType: 'JobRequisition',
        entityId: id,
      });
      await notify({
        type: 'recruitment.requisition_submitted',
        toUsers: (await approvers()).filter((u) => u !== r.requestedBy),
        params: { title: r.title },
      });
      return reqDto(await requisitionOr404(id));
    },
    /** Someone other than the requester decides. @param {string} id @param {{ decision: string, note?: string }} b */
    async decideRequisition(id, b) {
      const r = await requisitionOr404(id);
      if (r.requestedBy === ctx().userId)
        throw new ForbiddenError('own_request', 'Someone else must approve your requisition');
      const n = await db().jobRequisition.updateMany({
        where: { id, status: 'PENDING_APPROVAL' },
        data: {
          status: /** @type {any} */ (b.decision),
          decidedBy: ctx().userId,
          decidedAt: now(),
          decisionNote: b.note ?? null,
        },
      });
      if (!n.count) throw new ConflictError('wrong_status', 'This requisition is not waiting for approval');
      await audit(db(), {
        action: `recruitment.requisition_${b.decision.toLowerCase()}`,
        entityType: 'JobRequisition',
        entityId: id,
        changes: { note: b.note ?? null },
      });
      await notify({
        type: 'recruitment.requisition_decided',
        toUsers: [r.requestedBy],
        params: { title: r.title, decision: b.decision.toLowerCase() },
      });
      return reqDto(await requisitionOr404(id));
    },
    /** @param {string} id @param {'ON_HOLD' | 'CLOSED' | 'APPROVED'} status */
    async setRequisitionStatus(id, status) {
      const r = await requisitionOr404(id);
      const allowed = {
        ON_HOLD: ['APPROVED'],
        APPROVED: ['ON_HOLD'],
        CLOSED: ['APPROVED', 'ON_HOLD', 'DRAFT', 'REJECTED'],
      }[status];
      if (!allowed.includes(r.status))
        throw new ConflictError(
          'wrong_status',
          `A ${r.status.toLowerCase().replace('_', ' ')} requisition cannot become ${status.toLowerCase().replace('_', ' ')}`,
        );
      await db().jobRequisition.update({ where: { id }, data: { status } });
      if (status !== 'APPROVED')
        await db().jobPosting.updateMany({
          where: { requisitionId: id, status: 'PUBLISHED' },
          data: { status: status === 'CLOSED' ? 'CLOSED' : 'PAUSED' },
        });
      await audit(db(), {
        action: 'recruitment.requisition_status',
        entityType: 'JobRequisition',
        entityId: id,
        changes: { status },
      });
      return reqDto(await requisitionOr404(id));
    },

    // ── Postings ──
    async postings() {
      const rows = await db().jobPosting.findMany({ orderBy: { createdAt: 'desc' }, take: 500 });
      const counts = await db().jobApplication.groupBy({
        by: ['postingId', 'status'],
        _count: { _all: true },
      });
      return rows.map((p) =>
        postingDto(
          p,
          Object.fromEntries(
            counts.filter((c) => c.postingId === p.id).map((c) => [c.status, c._count._all]),
          ),
        ),
      );
    },
    /** @param {string} id */
    async posting(id) {
      return postingDto(await postingOr404(id));
    },
    /** @param {any} b */
    async createPosting(b) {
      const r = await requisitionOr404(b.requisitionId);
      if (r.status !== 'APPROVED')
        throw new ConflictError('requisition_not_approved', 'Only approved requisitions can be posted');
      const base = b.slug ?? slugify(b.title);
      let slug = base;
      for (let i = 2; await db().jobPosting.findFirst({ where: { slug } }); i++) slug = `${base}-${i}`;
      const id = newId();
      await db().jobPosting.create({
        data: {
          id,
          requisitionId: r.id,
          slug,
          title: b.title,
          description: b.description,
          location: b.location ?? r.location ?? null,
          workMode: b.workMode,
          isPublic: b.isPublic,
          pipelineStages: b.pipelineStages,
          closesAt: b.closesAt ? new Date(b.closesAt) : null,
        },
      });
      await audit(db(), {
        action: 'recruitment.posting_created',
        entityType: 'JobPosting',
        entityId: id,
        changes: { slug },
      });
      return service.posting(id);
    },
    /** @param {string} id @param {any} b */
    async updatePosting(id, b) {
      const p = await postingOr404(id);
      if (p.status === 'CLOSED') throw new ConflictError('closed', 'Closed postings cannot be changed');
      if (b.pipelineStages) {
        // Stages with applications in them cannot disappear.
        const used = await db().jobApplication.groupBy({ by: ['stage'], where: { postingId: id } });
        const lost = used.map((u) => u.stage).filter((s) => !b.pipelineStages.includes(s));
        if (lost.length)
          throw new ValidationError([
            { path: 'body.pipelineStages', message: `Move the applications out of: ${lost.join(', ')}` },
          ]);
      }
      await db().jobPosting.update({
        where: { id },
        data: {
          ...b,
          ...(b.closesAt !== undefined ? { closesAt: b.closesAt ? new Date(b.closesAt) : null } : {}),
        },
      });
      return service.posting(id);
    },
    /** @param {string} id @param {'PUBLISHED' | 'PAUSED' | 'CLOSED'} status */
    async setPostingStatus(id, status) {
      const p = await postingOr404(id);
      if (p.status === 'CLOSED') throw new ConflictError('closed', 'This posting is closed');
      if (status === 'PUBLISHED' && p.requisition.status !== 'APPROVED')
        throw new ConflictError(
          'requisition_not_approved',
          'The requisition is not approved (or is on hold)',
        );
      await db().jobPosting.update({
        where: { id },
        data: { status, ...(status === 'PUBLISHED' && !p.publishedAt ? { publishedAt: now() } : {}) },
      });
      await audit(db(), {
        action: 'recruitment.posting_status',
        entityType: 'JobPosting',
        entityId: id,
        changes: { status },
      });
      return service.posting(id);
    },

    // ── Careers page ──
    async careersPage() {
      const t = await platformDb().tenant.findUnique({
        where: { id: ctx().tenantId },
        select: { slug: true, name: true },
      });
      const p = await db().careersPage.findUnique({ where: { tenantId: ctx().tenantId } });
      return {
        url: `${appUrl}/careers/${t?.slug}`,
        enabled: p?.enabled ?? false,
        headline: p?.headline ?? null,
        intro: p?.intro ?? null,
        privacyNotice: p?.privacyNotice ?? DEFAULT_PRIVACY_NOTICE,
      };
    },
    /** @param {any} b */
    async setCareersPage(b) {
      await db().careersPage.upsert({
        where: { tenantId: ctx().tenantId },
        create: { ...b },
        update: { ...b },
      });
      await audit(db(), {
        action: 'recruitment.careers_page_changed',
        entityType: 'CareersPage',
        entityId: null,
        changes: { enabled: b.enabled },
      });
      return service.careersPage();
    },

    // ── Candidates and the pipeline ──
    /** @param {{ q?: string, postingId?: string, limit: number }} q */
    async candidates(q) {
      const rows = await db().candidate.findMany({
        where: {
          deletedAt: null,
          ...(q.q
            ? {
                OR: [
                  { firstName: { contains: q.q } },
                  { lastName: { contains: q.q } },
                  { email: { contains: q.q } },
                ],
              }
            : {}),
          ...(q.postingId ? { jobApplications: { some: { postingId: q.postingId } } } : {}),
        },
        include: { jobApplications: { include: { posting: true } } },
        orderBy: { updatedAt: 'desc' },
        take: q.limit,
      });
      return rows.map((c) => ({
        id: c.id,
        name: fullName(c),
        email: c.email,
        source: c.source,
        skills: /** @type {any} */ (c.parsedProfile)?.skills ?? [],
        applications: c.jobApplications.map((a) => ({
          id: a.id,
          posting: a.posting.title,
          stage: a.stage,
          status: a.status,
        })),
        updatedAt: c.updatedAt,
      }));
    },
    /** @param {string} id */
    async candidate(id) {
      const c = await db().candidate.findUnique({
        where: { id },
        include: {
          jobApplications: {
            include: {
              posting: true,
              activities: { orderBy: { createdAt: 'desc' }, take: 50 },
              interviews: true,
              offer: true,
            },
          },
        },
      });
      if (!c || c.deletedAt) throw new NotFoundError();
      return {
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
        source: c.source,
        consentTalentPool: c.consentTalentPool,
        retentionUntil: dateToYmd(c.retentionUntil),
        resume: c.resumeKey ? { fileName: c.resumeFileName, scan: c.resumeScanStatus } : null,
        parsed: c.parsedProfile,
        applications: c.jobApplications.map((a) => ({
          id: a.id,
          postingId: a.postingId,
          posting: a.posting.title,
          stages: a.posting.pipelineStages,
          stage: a.stage,
          status: a.status,
          appliedAt: a.appliedAt,
          coverNote: a.coverNote,
          rejectedReason: a.rejectedReason,
          interviews: a.interviews.map((i) => ({
            id: i.id,
            round: i.round,
            start: i.scheduledStart,
            end: i.scheduledEnd,
            mode: i.mode,
            status: i.status,
          })),
          offer: a.offer ? { id: a.offer.id, status: a.offer.status } : null,
          activities: a.activities.map((x) => ({
            type: x.type,
            from: x.fromStage,
            to: x.toStage,
            note: x.note,
            at: x.createdAt,
          })),
        })),
      };
    },
    /** A 60-second link to the resume (only once it passed the file check); logged. @param {string} id */
    async resumeUrl(id) {
      const c = await db().candidate.findUnique({ where: { id } });
      if (!c || c.deletedAt || !c.resumeKey) throw new NotFoundError();
      if (c.resumeScanStatus !== 'CLEAN')
        throw new ConflictError('not_ready', 'The resume is still being checked');
      await audit(db(), { action: 'recruitment.resume_viewed', entityType: 'Candidate', entityId: id });
      return {
        url: await files.downloadUrl(bucket, c.resumeKey, c.resumeFileName ?? 'resume'),
        expiresInSec: 60,
      };
    },
    /** A recruiter adds someone found elsewhere (no resume yet). @param {any} b */
    async addCandidate(b) {
      const p = await postingOr404(b.postingId);
      if (p.status === 'CLOSED') throw new ConflictError('closed', 'This posting is closed');
      const out = await service.upsertApplication({
        posting: p,
        person: {
          firstName: b.firstName,
          lastName: b.lastName ?? null,
          email: b.email,
          phone: b.phone ?? null,
        },
        source: b.source,
        consentTalentPool: false,
        note: b.note,
      });
      return { candidateId: out.candidateId, applicationId: out.applicationId, created: out.created };
    },
    /**
     * Shared by the careers page and manual adds: one candidate per email per company; a second application to
     * the same posting changes nothing.
     * @param {{ posting: any, person: any, source: string, consentTalentPool: boolean, coverNote?: string | null, resume?: any, note?: string }} a
     */
    async upsertApplication(a) {
      const t = now();
      return db().$transaction(async (/** @type {any} */ tx) => {
        let c = await tx.candidate.findFirst({ where: { email: a.person.email } });
        if (c?.deletedAt) c = null;
        if (!c) {
          c = await tx.candidate.create({
            data: {
              id: newId(),
              ...a.person,
              source: a.source,
              consentTalentPool: a.consentTalentPool,
              ...(a.resume ?? {}),
            },
          });
        } else {
          c = await tx.candidate.update({
            where: { id: c.id },
            data: {
              ...a.person,
              consentTalentPool: a.consentTalentPool || c.consentTalentPool,
              ...(a.resume ?? {}),
            },
          });
        }
        const existing = await tx.jobApplication.findFirst({
          where: { postingId: a.posting.id, candidateId: c.id },
        });
        if (existing) return { candidateId: c.id, applicationId: existing.id, created: false };
        const id = newId();
        await tx.jobApplication.create({
          data: {
            id,
            postingId: a.posting.id,
            candidateId: c.id,
            stage: FIRST_STAGE,
            appliedAt: t,
            stageChangedAt: t,
            source: a.source === 'CAREERS' ? 'CAREERS' : a.source,
            coverNote: a.coverNote ?? null,
          },
        });
        await activity(tx, id, 'APPLIED', { toStage: FIRST_STAGE, note: a.note ?? null });
        await tx.candidate.update({ where: { id: c.id }, data: { retentionUntil: null } });
        return { candidateId: c.id, applicationId: id, created: true };
      });
    },
    /** The pipeline of one posting, by stage. @param {string} postingId */
    async board(postingId) {
      const p = await postingOr404(postingId);
      const apps = await db().jobApplication.findMany({
        where: { postingId, status: 'ACTIVE' },
        include: { candidate: true },
        orderBy: { stageChangedAt: 'asc' },
      });
      const stages = /** @type {string[]} */ (p.pipelineStages);
      return {
        posting: postingDto(p),
        stages: stages.map((s) => ({
          name: s,
          applications: apps
            .filter((x) => x.stage === s)
            .map((x) => ({
              id: x.id,
              candidateId: x.candidateId,
              name: fullName(x.candidate),
              skills: /** @type {any} */ (x.candidate.parsedProfile)?.skills?.slice(0, 5) ?? [],
              appliedAt: x.appliedAt,
              since: x.stageChangedAt,
            })),
        })),
      };
    },
    /** @param {string} id @param {{ stage: string, note?: string }} b */
    async moveStage(id, b) {
      const a = await applicationOr404(id);
      if (a.status !== 'ACTIVE') throw new ConflictError('not_active', 'This application is closed');
      const stages = /** @type {string[]} */ (a.posting.pipelineStages);
      if (!stages.includes(b.stage))
        throw new ValidationError([{ path: 'body.stage', message: `Choose one of: ${stages.join(', ')}` }]);
      if (b.stage === a.stage) return service.candidate(a.candidateId);
      await db().$transaction(async (/** @type {any} */ tx) => {
        await tx.jobApplication.update({ where: { id }, data: { stage: b.stage, stageChangedAt: now() } });
        await activity(tx, id, 'STAGE', { fromStage: a.stage, toStage: b.stage, note: b.note ?? null });
      });
      return service.candidate(a.candidateId);
    },
    /** @param {string} id @param {{ reason: string }} b */
    async reject(id, b) {
      const a = await applicationOr404(id);
      if (a.status !== 'ACTIVE') throw new ConflictError('not_active', 'This application is closed');
      if (a.offer && ['SENT', 'ACCEPTED'].includes(a.offer.status))
        throw new ConflictError('offer_out', 'Withdraw the offer first');
      await db().$transaction(async (/** @type {any} */ tx) => {
        await tx.jobApplication.update({
          where: { id },
          data: { status: 'REJECTED', rejectedReason: b.reason, decidedAt: now() },
        });
        await activity(tx, id, 'REJECTED', { fromStage: a.stage, note: b.reason });
        await refreshRetention(tx, a.candidateId);
      });
      return service.candidate(a.candidateId);
    },
    /** @param {string} id @param {{ note: string }} b */
    async addNote(id, b) {
      const a = await applicationOr404(id);
      await activity(db(), id, 'NOTE', { note: b.note });
      return service.candidate(a.candidateId);
    },

    // ── Interviews ──
    /** @param {any} b */
    async scheduleInterview(b) {
      const a = await applicationOr404(b.applicationId);
      if (a.status !== 'ACTIVE') throw new ConflictError('not_active', 'This application is closed');
      const ids = [...new Set(/** @type {string[]} */ (b.interviewerEmployeeIds))];
      const found = await db().employee.count({ where: { id: { in: ids }, status: { not: 'EXITED' } } });
      if (found !== ids.length)
        throw new ValidationError([
          { path: 'body.interviewerEmployeeIds', message: 'Choose current employees as interviewers' },
        ]);
      const id = newId();
      await db().$transaction(async (/** @type {any} */ tx) => {
        await tx.interview.create({
          data: {
            id,
            applicationId: a.id,
            round: b.round,
            scheduledStart: new Date(b.scheduledStart),
            scheduledEnd: new Date(b.scheduledEnd),
            mode: b.mode,
            locationOrLink: b.locationOrLink ?? null,
            interviewerEmployeeIds: ids,
          },
        });
        await activity(tx, a.id, 'INTERVIEW', { note: `Round ${b.round} scheduled` });
      });
      await notify({
        type: 'recruitment.interview_assigned',
        toEmployees: ids,
        params: {
          role: a.posting.title,
          when: new Date(b.scheduledStart).toISOString().slice(0, 16).replace('T', ' '),
        },
      });
      return service.interview(id);
    },
    /**
     * One interview. Recruiters see all feedback; an interviewer sees the others' feedback only after giving theirs
     * (so nobody is swayed by it).
     * @param {string} id
     */
    async interview(id) {
      const i = await db().interview.findUnique({
        where: { id },
        include: { interviewFeedbacks: true, application: { include: { candidate: true, posting: true } } },
      });
      if (!i) throw new NotFoundError();
      const me = ctx().employeeId;
      const panel = /** @type {string[]} */ (i.interviewerEmployeeIds);
      const recruiter = holds('recruitment.manage');
      if (!recruiter && !(me && panel.includes(me))) throw new NotFoundError();
      const mine = i.interviewFeedbacks.find((f) => f.interviewerEmployeeId === me);
      const people = await db().employee.findMany({
        where: { id: { in: panel } },
        select: { id: true, firstName: true, lastName: true },
      });
      const name = (/** @type {string} */ eid) => {
        const p = people.find((x) => x.id === eid);
        return p ? fullName(p) : '—';
      };
      return {
        id: i.id,
        applicationId: i.applicationId,
        candidate: fullName(i.application.candidate),
        candidateId: recruiter ? i.application.candidateId : null,
        role: i.application.posting.title,
        round: i.round,
        start: i.scheduledStart,
        end: i.scheduledEnd,
        mode: i.mode,
        locationOrLink: i.locationOrLink,
        status: i.status,
        panel: panel.map((eid) => ({
          employeeId: eid,
          name: name(eid),
          submitted: i.interviewFeedbacks.some((f) => f.interviewerEmployeeId === eid),
        })),
        canGiveFeedback: Boolean(me && panel.includes(me) && !mine && i.status !== 'CANCELLED'),
        feedback:
          recruiter || mine
            ? i.interviewFeedbacks.map((f) => ({
                interviewer: name(f.interviewerEmployeeId),
                recommendation: f.recommendation,
                rating: f.rating,
                scorecard: f.scorecard,
                notes: f.notes,
                submittedAt: f.submittedAt,
              }))
            : [],
      };
    },
    /** Names only, so a recruiter can pick a panel without reading employee records. */
    async interviewerOptions() {
      const rows = await db().employee.findMany({
        where: { status: { not: 'EXITED' }, deletedAt: null },
        select: { id: true, firstName: true, lastName: true, preferredName: true },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
        take: 1000,
      });
      return rows.map((e) => ({
        id: e.id,
        name: fullName({ ...e, firstName: e.preferredName || e.firstName }),
      }));
    },
    /** Interviews the caller is on (or all upcoming, for recruiters). */
    async interviews() {
      const me = ctx().employeeId;
      const rows = await db().interview.findMany({
        where: {
          status: { not: 'CANCELLED' },
          scheduledStart: { gte: new Date(now().getTime() - 30 * 86_400_000) },
        },
        include: { application: { include: { candidate: true, posting: true } }, interviewFeedbacks: true },
        orderBy: { scheduledStart: 'asc' },
        take: 500,
      });
      return rows
        .filter(
          (i) =>
            holds('recruitment.manage') ||
            (me && /** @type {string[]} */ (i.interviewerEmployeeIds).includes(me)),
        )
        .map((i) => ({
          id: i.id,
          candidate: fullName(i.application.candidate),
          role: i.application.posting.title,
          round: i.round,
          start: i.scheduledStart,
          mode: i.mode,
          status: i.status,
          onPanel: Boolean(me && /** @type {string[]} */ (i.interviewerEmployeeIds).includes(me)),
          myFeedbackDone: i.interviewFeedbacks.some((f) => f.interviewerEmployeeId === me),
        }));
    },
    /** @param {string} id */
    async cancelInterview(id) {
      if (!(await db().interview.findUnique({ where: { id } }))) throw new NotFoundError();
      const n = await db().interview.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: { status: 'CANCELLED' },
      });
      if (!n.count) throw new ConflictError('wrong_status', 'Only scheduled interviews can be cancelled');
      return service.interview(id);
    },
    /** Only people on the panel, once each. @param {string} id @param {any} b */
    async giveFeedback(id, b) {
      const i = await db().interview.findUnique({ where: { id }, include: { interviewFeedbacks: true } });
      const me = ctx().employeeId;
      if (!i || !me || !(/** @type {string[]} */ (i.interviewerEmployeeIds).includes(me)))
        throw new NotFoundError();
      if (i.status === 'CANCELLED') throw new ConflictError('cancelled', 'This interview was cancelled');
      if (i.scheduledStart > now())
        throw new ConflictError('not_started', 'Give feedback after the interview has started');
      try {
        await db().interviewFeedback.create({
          data: {
            id: newId(),
            interviewId: id,
            interviewerEmployeeId: me,
            rating: b.rating,
            recommendation: b.recommendation,
            scorecard: b.scorecard,
            notes: b.notes ?? null,
            submittedAt: now(),
          },
        });
      } catch (err) {
        if (/** @type {any} */ (err)?.code === 'P2002')
          throw new ConflictError('already_submitted', 'You already gave feedback');
        throw err;
      }
      const done =
        i.interviewFeedbacks.length + 1 >= /** @type {string[]} */ (i.interviewerEmployeeIds).length;
      if (done) await db().interview.update({ where: { id }, data: { status: 'COMPLETED' } });
      return service.interview(id);
    },

    // ── Offers ──
    async offers() {
      const rows = await db().offer.findMany({
        include: OFFER_INCLUDE,
        orderBy: { createdAt: 'desc' },
        take: 500,
      });
      return rows.map((o) => offerDto(o));
    },
    /** @param {string} id */
    async offer(id) {
      return offerDto(await offerOr404(id));
    },
    /** @param {any} b */
    async createOffer(b) {
      const a = await applicationOr404(b.applicationId);
      if (a.status !== 'ACTIVE') throw new ConflictError('not_active', 'This application is closed');
      if (a.stage !== OFFER_STAGE)
        throw new ConflictError('not_at_offer', `Move the application to "${OFFER_STAGE}" first`);
      if (!(await platformDb().currency.findUnique({ where: { code: b.currency } })))
        throw new ValidationError([{ path: 'body.currency', message: 'Unknown currency' }]);
      if (a.offer && !['DECLINED', 'EXPIRED', 'WITHDRAWN'].includes(a.offer.status))
        throw new ConflictError('offer_exists', 'This application already has an offer');
      if (a.offer) await db().offer.delete({ where: { id: a.offer.id } }); // a closed earlier offer is replaced
      const id = newId();
      await db().offer.create({
        data: {
          id,
          applicationId: a.id,
          currency: b.currency,
          annualCtc: b.annualCtc,
          joiningDate: ymdToDate(b.joiningDate),
          expiresAt: new Date(`${b.expiresOn}T23:59:59Z`),
          createdBy: ctx().userId,
        },
      });
      await activity(db(), a.id, 'OFFER', { note: 'Offer drafted' });
      await audit(db(), {
        action: 'recruitment.offer_created',
        entityType: 'Offer',
        entityId: id,
        changes: { currency: b.currency, annualCtc: b.annualCtc },
      });
      return service.offer(id);
    },
    /** @param {string} id */
    async submitOffer(id) {
      const o = await offerOr404(id);
      const n = await db().offer.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'PENDING_APPROVAL' },
      });
      if (!n.count) throw new ConflictError('wrong_status', 'Only draft offers can be submitted');
      await notify({
        type: 'recruitment.offer_submitted',
        toUsers: (await approvers()).filter((u) => u !== o.createdBy),
        params: { role: o.application.posting.title },
      });
      return service.offer(id);
    },
    /** Approved by someone other than its author. @param {string} id @param {{ decision: string, note?: string }} b */
    async decideOffer(id, b) {
      const o = await offerOr404(id);
      if (o.createdBy === ctx().userId)
        throw new ForbiddenError('own_request', 'Someone else must approve your offer');
      const n = await db().offer.updateMany({
        where: { id, status: 'PENDING_APPROVAL' },
        data:
          b.decision === 'APPROVED' ? { status: 'APPROVED', approvedBy: ctx().userId } : { status: 'DRAFT' },
      });
      if (!n.count) throw new ConflictError('wrong_status', 'This offer is not waiting for approval');
      await activity(db(), o.applicationId, 'OFFER', {
        note: b.decision === 'APPROVED' ? 'Offer approved' : `Offer sent back${b.note ? `: ${b.note}` : ''}`,
      });
      await audit(db(), {
        action: `recruitment.offer_${b.decision.toLowerCase()}`,
        entityType: 'Offer',
        entityId: id,
        changes: { note: b.note ?? null },
      });
      return service.offer(id);
    },
    /** Builds the letter and emails the candidate a single-use link to answer. @param {string} id */
    async sendOffer(id) {
      const o = await offerOr404(id);
      if (o.status !== 'APPROVED')
        throw new ConflictError('wrong_status', 'Only approved offers can be sent');
      if (o.expiresAt && o.expiresAt < now())
        throw new ConflictError('expired', 'Choose a later response date first');
      const tenant = await platformDb().tenant.findUnique({
        where: { id: ctx().tenantId },
        select: { name: true },
      });
      const currency = await platformDb().currency.findUnique({ where: { code: o.currency } });
      const a = o.application;
      const bytes = await buildOfferLetterPdf({
        company: tenant?.name ?? '',
        candidate: fullName(a.candidate),
        role: a.posting.title,
        department: null,
        location: a.posting.location,
        employmentType: a.posting.requisition.employmentType,
        currency: o.currency,
        annualCtc: o.annualCtc.toFixed(4),
        minorUnits: currency?.minorUnits ?? 2,
        joiningDate: /** @type {string} */ (dateToYmd(o.joiningDate)),
        expiresOn: /** @type {string} */ (dateToYmd(o.expiresAt)),
        issuedOn: /** @type {string} */ (dateToYmd(now())),
        reference: o.id.slice(0, 8).toUpperCase(),
      });
      const key = `tenant/${ctx().tenantId}/recruitment/offers/${o.id}.pdf`;
      await files.put(bucket, key, Buffer.from(bytes), 'application/pdf');
      const token = randomBytes(32).toString('base64url');
      const n = await db().offer.updateMany({
        where: { id, status: 'APPROVED' },
        data: {
          status: 'SENT',
          sentAt: now(),
          letterKey: key,
          letterSha256: sha256(bytes),
          responseTokenHash: sha256(token),
        },
      });
      if (!n.count) throw new ConflictError('wrong_status', 'Only approved offers can be sent');
      await activity(db(), o.applicationId, 'OFFER', { note: 'Offer sent' });
      await audit(db(), { action: 'recruitment.offer_sent', entityType: 'Offer', entityId: id });
      await queues?.notifications?.add('email', {
        template: 'offer',
        to: a.candidate.email,
        data: {
          name: a.candidate.firstName,
          company: tenant?.name ?? '',
          role: a.posting.title,
          expiresOn: /** @type {string} */ (dateToYmd(o.expiresAt)),
          url: `${appUrl}/offer/${token}`,
        },
      });
      return service.offer(id);
    },
    /** @param {string} id @param {{ reason: string }} b */
    async withdrawOffer(id, b) {
      const o = await offerOr404(id);
      const n = await db().offer.updateMany({
        where: { id, status: { in: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT'] } },
        data: { status: 'WITHDRAWN', responseTokenHash: null },
      });
      if (!n.count) throw new ConflictError('wrong_status', 'This offer can no longer be withdrawn');
      await activity(db(), o.applicationId, 'OFFER', { note: `Offer withdrawn: ${b.reason}` });
      await audit(db(), {
        action: 'recruitment.offer_withdrawn',
        entityType: 'Offer',
        entityId: id,
        changes: { reason: b.reason },
      });
      return service.offer(id);
    },
    /** A letter link for staff (60 seconds). @param {string} id */
    async letterUrl(id) {
      const o = await offerOr404(id);
      if (!o.letterKey) throw new NotFoundError();
      return {
        url: await files.downloadUrl(bucket, o.letterKey, `offer-${o.id.slice(0, 8)}.pdf`),
        expiresInSec: 60,
      };
    },

    // ── The candidate answers (public, by token; runs inside the offer's company) ──
    /** @param {string} token */
    offerByToken(token) {
      return inOfferCompany(token, async (o) => {
        const tenant = await platformDb().tenant.findUnique({
          where: { id: o.tenantId },
          select: { name: true },
        });
        const expired = o.status === 'SENT' && o.expiresAt && o.expiresAt < now();
        return {
          company: tenant?.name ?? '',
          candidate: o.application.candidate.firstName,
          role: o.application.posting.title,
          currency: o.currency,
          annualCtc: o.annualCtc.toFixed(4),
          joiningDate: dateToYmd(o.joiningDate),
          expiresOn: dateToYmd(o.expiresAt),
          status: expired ? 'EXPIRED' : o.status,
          letterUrl: o.letterKey ? await files.downloadUrl(bucket, o.letterKey, 'offer-letter.pdf') : null,
        };
      });
    },
    /** @param {string} token @param {{ decision: 'ACCEPT' | 'DECLINE', reason?: string }} b */
    respondByToken(token, b) {
      return inOfferCompany(token, async (o) => {
        if (o.expiresAt && o.expiresAt < now())
          throw new ConflictError(
            'expired',
            'This offer has expired. Contact the company if you are still interested.',
          );
        const status = b.decision === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
        const n = await db().offer.updateMany({
          where: { id: o.id, status: 'SENT' },
          data: {
            status,
            respondedAt: now(),
            declineReason: b.decision === 'DECLINE' ? (b.reason ?? null) : null,
          },
        });
        if (!n.count) throw new ConflictError('already_answered', 'This offer was already answered');
        await activity(db(), o.applicationId, 'OFFER', {
          note: status === 'ACCEPTED' ? 'Offer accepted' : `Offer declined${b.reason ? `: ${b.reason}` : ''}`,
        });
        await audit(db(), {
          actorType: 'SYSTEM',
          action: `recruitment.offer_${status.toLowerCase()}`,
          entityType: 'Offer',
          entityId: o.id,
        });
        if (o.createdBy)
          await notify({
            type: 'recruitment.offer_responded',
            toUsers: [o.createdBy],
            params: { role: o.application.posting.title, answer: status.toLowerCase() },
          });
        return { status };
      });
    },

    /**
     * Turns an accepted offer into an employee record (status preboarding until the joining date).
     * @param {string} id @param {{ legalEntityId: string }} b
     */
    async hire(id, b) {
      const o = await offerOr404(id);
      if (o.status !== 'ACCEPTED')
        throw new ConflictError('not_accepted', 'Only accepted offers can be turned into employees');
      if (o.employeeId) throw new ConflictError('already_hired', 'This candidate is already an employee');
      if (!employees) throw new Error('Employees service missing');
      const a = o.application;
      const req = a.posting.requisition;
      const emp = await employees.create(
        {
          firstName: a.candidate.firstName,
          lastName: a.candidate.lastName ?? undefined,
          personalEmail: a.candidate.email,
          phone: a.candidate.phone ?? undefined,
          legalEntityId: b.legalEntityId,
          dateOfJoining: dateToYmd(o.joiningDate),
          employmentType: req.employmentType,
          workMode: a.posting.workMode,
          ...(req.departmentId ? { departmentId: req.departmentId } : {}),
          ...(req.designationId ? { designationId: req.designationId } : {}),
        },
        { source: 'recruitment' },
      );
      await db().$transaction(async (/** @type {any} */ tx) => {
        await tx.offer.update({ where: { id }, data: { employeeId: emp.id } });
        await tx.jobApplication.update({ where: { id: a.id }, data: { status: 'HIRED', decidedAt: now() } });
        await activity(tx, a.id, 'HIRED', { note: `Employee ${emp.employeeCode} created` });
        await refreshRetention(tx, a.candidateId);
        // Enough people hired: the requisition is filled.
        const hired = await tx.jobApplication.count({
          where: { status: 'HIRED', posting: { requisitionId: req.id } },
        });
        if (hired >= req.headcount) {
          await tx.jobRequisition.update({ where: { id: req.id }, data: { status: 'CLOSED' } });
          await tx.jobPosting.updateMany({
            where: { requisitionId: req.id, status: { not: 'CLOSED' } },
            data: { status: 'CLOSED' },
          });
        }
      });
      await audit(db(), {
        action: 'recruitment.hired',
        entityType: 'Offer',
        entityId: id,
        changes: { employeeId: emp.id },
      });
      return { employeeId: emp.id, employeeCode: emp.employeeCode, offer: await service.offer(id) };
    },

    // ── Background jobs (per company) ──
    /** Expires unanswered offers past their date and erases candidates past retention. */
    async daily() {
      const t = now();
      const expired = await db().offer.updateMany({
        where: { status: 'SENT', expiresAt: { lt: t } },
        data: { status: 'EXPIRED', responseTokenHash: null },
      });
      const due = await db().candidate.findMany({
        where: {
          deletedAt: null,
          retentionUntil: { lt: t },
          jobApplications: { none: { status: 'ACTIVE' } },
        },
        take: 500,
      });
      for (const c of due) {
        if (c.resumeKey) await files?.remove(bucket, c.resumeKey).catch(() => {});
        await db().candidate.update({
          where: { id: c.id },
          data: {
            firstName: 'Removed',
            lastName: null,
            email: `removed-${c.id}@invalid`,
            phone: null,
            resumeKey: null,
            resumeFileName: null,
            parsedProfile: Prisma.DbNull,
            deletedAt: t,
          },
        });
        await audit(db(), {
          actorType: 'SYSTEM',
          action: 'recruitment.candidate_erased',
          entityType: 'Candidate',
          entityId: c.id,
          changes: { reason: 'retention' },
        });
      }
      return { offersExpired: expired.count, candidatesErased: due.length };
    },
  };
  return service;
}
