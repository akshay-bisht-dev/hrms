// @ts-check
/**
 * The public careers page (REC-01) and applying to a job. Public endpoints are protected by per-IP limits (in
 * the routes), a honeypot field, and a CAPTCHA (Cloudflare Turnstile) when configured: always in production.
 * The resume goes straight to private storage through a 5-minute upload link that is bound, by a signed token,
 * to one company, one job and one file; the worker checks and parses it. The answer is the same whether or not
 * the person applied before, so the page never reveals who is a candidate.
 */
import { newId } from '@hrms/shared/ids';
import { runWithContext } from '../../lib/context.js';
import { db, platformDb } from '../../lib/db.js';
import { AppError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { RESUME_MAX_BYTES } from './verify-resume.js';

const LIVE = ['TRIAL', 'ACTIVE', 'PAST_DUE'];
const EXT = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

/**
 * @param {{ jwt: { sign: Function, verify: Function }, files?: any, bucket: string, recruitment: any,
 *           queues?: { files?: { add: Function }, notifications?: { add: Function } },
 *           turnstileSecret?: string, turnstileSiteKey?: string, fetchImpl?: typeof fetch, now?: () => Date }} deps
 */
export function createCareersService({
  jwt,
  files,
  bucket,
  recruitment,
  queues,
  turnstileSecret,
  turnstileSiteKey,
  fetchImpl = fetch,
  now = () => new Date(),
}) {
  /** The company behind a careers URL, only if its page is on. @param {string} slug */
  async function company(slug) {
    const t = await platformDb().tenant.findUnique({
      where: { slug },
      select: { id: true, name: true, status: true },
    });
    if (!t || !LIVE.includes(t.status)) throw new NotFoundError();
    const page = await platformDb().careersPage.findUnique({ where: { tenantId: t.id } });
    if (!page?.enabled) throw new NotFoundError();
    return { tenant: t, page };
  }
  /** An open public job of that company. @param {string} tenantId @param {string} jobSlug */
  async function openJob(tenantId, jobSlug) {
    const j = await platformDb().jobPosting.findFirst({
      where: {
        tenantId,
        slug: jobSlug,
        status: 'PUBLISHED',
        isPublic: true,
        OR: [{ closesAt: null }, { closesAt: { gt: now() } }],
      },
      include: { requisition: { select: { employmentType: true } } },
    });
    if (!j) throw new NotFoundError();
    return j;
  }
  const jobDto = (/** @type {any} */ j, full = false) => ({
    slug: j.slug,
    title: j.title,
    location: j.location,
    workMode: j.workMode,
    employmentType: j.requisition.employmentType,
    publishedAt: j.publishedAt,
    closesAt: j.closesAt,
    ...(full ? { description: j.description } : {}),
  });

  async function captchaOk(/** @type {string | undefined} */ token, /** @type {string | null} */ ip) {
    if (!turnstileSecret) return true; // development and tests; production refuses to start without keys
    if (!token) return false;
    try {
      const body = new URLSearchParams({
        secret: turnstileSecret,
        response: token,
        ...(ip ? { remoteip: ip } : {}),
      });
      const r = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body,
      });
      return Boolean((await r.json())?.success);
    } catch {
      return false;
    }
  }

  return {
    /** @param {string} slug */
    async page(slug) {
      const { tenant, page } = await company(slug);
      const jobs = await platformDb().jobPosting.findMany({
        where: {
          tenantId: tenant.id,
          status: 'PUBLISHED',
          isPublic: true,
          OR: [{ closesAt: null }, { closesAt: { gt: now() } }],
        },
        include: { requisition: { select: { employmentType: true } } },
        orderBy: { publishedAt: 'desc' },
        take: 200,
      });
      return {
        company: tenant.name,
        headline: page.headline,
        intro: page.intro,
        privacyNotice: page.privacyNotice,
        captchaSiteKey: turnstileSecret ? (turnstileSiteKey ?? null) : null,
        jobs: jobs.map((j) => jobDto(j)),
      };
    },
    /** @param {string} slug @param {string} jobSlug */
    async job(slug, jobSlug) {
      const { tenant, page } = await company(slug);
      return {
        company: tenant.name,
        privacyNotice: page.privacyNotice,
        captchaSiteKey: turnstileSecret ? (turnstileSiteKey ?? null) : null,
        job: jobDto(await openJob(tenant.id, jobSlug), true),
      };
    },
    /** A 5-minute upload link for one resume, and a token binding it to this job. @param {string} slug @param {string} jobSlug @param {any} b */
    async uploadUrl(slug, jobSlug, b) {
      const { tenant } = await company(slug);
      const j = await openJob(tenant.id, jobSlug);
      if (!files) throw new AppError(503, 'storage_unavailable', 'Uploads are not available right now');
      const key = `tenant/${tenant.id}/recruitment/resumes/${newId()}.${/** @type {any} */ (EXT)[b.mimeType]}`;
      const url = await files.uploadUrl(bucket, key, b.mimeType);
      const uploadToken = await jwt.sign(
        { t: tenant.id, p: j.id, k: key, n: b.fileName, m: b.mimeType },
        { subject: 'resume', audience: 'resume-upload', ttlSec: 1800 },
      );
      return {
        uploadUrl: url,
        headers: { 'Content-Type': b.mimeType },
        uploadToken,
        maxBytes: RESUME_MAX_BYTES,
      };
    },
    /**
     * Applies. Always answers the same way when the request is well-formed, so it reveals nothing about existing
     * candidates; a honeypot hit is quietly dropped.
     * @param {string} slug @param {string} jobSlug @param {any} b @param {{ ip: string | null, requestId: string }} meta
     */
    async apply(slug, jobSlug, b, meta) {
      const { tenant } = await company(slug);
      const j = await openJob(tenant.id, jobSlug);
      if (b.website) return { received: true }; // a bot filled the hidden field
      if (!(await captchaOk(b.captchaToken, meta.ip)))
        throw new ValidationError([
          { path: 'body.captchaToken', message: 'Please complete the check that you are not a robot' },
        ]);
      let claims;
      try {
        claims = await jwt.verify(b.uploadToken, 'resume-upload');
      } catch {
        throw new ValidationError([{ path: 'body.uploadToken', message: 'Upload your resume again' }]);
      }
      if (claims.t !== tenant.id || claims.p !== j.id)
        throw new ValidationError([{ path: 'body.uploadToken', message: 'Upload your resume again' }]);
      try {
        const head = await files.head(bucket, String(claims.k));
        if (Number(head.ContentLength ?? 0) > RESUME_MAX_BYTES)
          throw new ValidationError([
            { path: 'body.uploadToken', message: 'The resume is larger than 5 MB' },
          ]);
      } catch (err) {
        if (err instanceof ValidationError) throw err;
        throw new ValidationError([
          { path: 'body.uploadToken', message: 'Upload your resume before applying' },
        ]);
      }
      return runWithContext({ requestId: meta.requestId, tenantId: tenant.id }, async () => {
        const before = await db().candidate.findFirst({
          where: { email: b.email, deletedAt: null },
          select: { resumeKey: true },
        });
        const out = await recruitment.upsertApplication({
          posting: j,
          person: {
            firstName: b.firstName,
            lastName: b.lastName ?? null,
            email: b.email,
            phone: b.phone ?? null,
          },
          source: 'CAREERS',
          consentTalentPool: b.consentTalentPool,
          coverNote: b.coverNote ?? null,
          resume: {
            resumeKey: String(claims.k),
            resumeFileName: String(claims.n).slice(0, 255),
            resumeScanStatus: 'PENDING',
          },
        });
        // The newest resume replaces the old one.
        if (before?.resumeKey && before.resumeKey !== claims.k)
          await files.remove(bucket, before.resumeKey).catch(() => {});
        await queues?.files?.add(
          'verify-resume',
          { tenantId: tenant.id, candidateId: out.candidateId, key: String(claims.k) },
          { jobId: `resume-${out.candidateId}-${String(claims.k).split('/').pop()?.split('.')[0]}` },
        );
        if (out.created)
          await queues?.notifications?.add('email', {
            template: 'application-received',
            to: b.email,
            data: { name: b.firstName, company: tenant.name, role: j.title },
          });
        return { received: true };
      });
    },
  };
}
