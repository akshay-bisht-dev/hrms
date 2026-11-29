// @ts-check
import { Router } from 'express';
import { z } from 'zod';
import {
  ApplyBody,
  CandidateQuery,
  CareersPageBody,
  DecisionBody,
  FeedbackBody,
  InterviewBody,
  ManualCandidateBody,
  MoveStageBody,
  NoteBody,
  OfferBody,
  OfferDecisionBody,
  OfferResponseBody,
  PostingBody,
  PostingPatch,
  PostingStatusBody,
  RejectBody,
  RequisitionBody,
  RequisitionPatch,
  ResumeUploadBody,
  WithdrawBody,
} from '@hrms/shared/schemas/recruitment';
import { IdParams } from '../../lib/crud.js';
import { ipRateLimit } from '../../middleware/rate-limit.js';
import { validate } from '../../middleware/validate.js';
import { registry } from '../../openapi/registry.js';

const json = (/** @type {any} */ schema) => ({ body: { content: { 'application/json': { schema } } } });
const docAt =
  (/** @type {string} */ base, /** @type {string} */ tag) =>
  (/** @type {string} */ method, /** @type {string} */ path, /** @type {string} */ summary, extra = {}) =>
    registry.registerPath({
      method: /** @type {any} */ (method),
      path: `${base}${path}`,
      tags: [tag],
      summary,
      responses: { 200: { description: 'OK' } },
      ...extra,
    });
const byId = { request: { params: IdParams } };
const withBody = (/** @type {any} */ s) => ({ request: { params: IdParams, ...json(s) } });
const ReqListQuery = z
  .object({
    status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'ON_HOLD', 'CLOSED']).optional(),
  })
  .strict();
const ReqStatusBody = z.object({ status: z.enum(['ON_HOLD', 'APPROVED', 'CLOSED']) }).strict();
const HireBody = z.object({ legalEntityId: z.uuid() }).strict();

const r = docAt('/api/v1/recruitment', 'Recruitment');
r('get', '/requisitions', 'Job requisitions', { request: { query: ReqListQuery } });
r('post', '/requisitions', 'New requisition (draft)', { request: json(RequisitionBody) });
r('patch', '/requisitions/{id}', 'Change a draft or rejected requisition', withBody(RequisitionPatch));
r('post', '/requisitions/{id}/submit', 'Ask for approval', byId);
r(
  'post',
  '/requisitions/{id}/decision',
  'Approve or reject (recruitment.offer.approve; never your own)',
  withBody(DecisionBody),
);
r('post', '/requisitions/{id}/status', 'Put on hold, resume or close', withBody(ReqStatusBody));
r('get', '/postings', 'Job postings with application counts');
r('post', '/postings', 'New posting for an approved requisition', { request: json(PostingBody) });
r('get', '/postings/{id}', 'One posting', byId);
r('patch', '/postings/{id}', 'Change a posting', withBody(PostingPatch));
r('post', '/postings/{id}/status', 'Publish, pause or close', withBody(PostingStatusBody));
r('get', '/postings/{id}/board', 'The pipeline of a posting, by stage', byId);
r('get', '/careers-page', 'Careers page settings and address');
r('put', '/careers-page', 'Change the careers page', { request: json(CareersPageBody) });
r('get', '/candidates', 'Candidates', { request: { query: CandidateQuery } });
r('post', '/candidates', 'Add a candidate found elsewhere to a posting', {
  request: json(ManualCandidateBody),
});
r('get', '/candidates/{id}', 'One candidate with applications, history and interviews', byId);
r('post', '/candidates/{id}/resume-url', 'A 60-second link to the resume (logged)', byId);
r('post', '/applications/{id}/stage', 'Move to another stage', withBody(MoveStageBody));
r('post', '/applications/{id}/reject', 'Reject with a reason', withBody(RejectBody));
r('post', '/applications/{id}/notes', 'Add a note', withBody(NoteBody));
r('get', '/interviews', 'Interviews you are on (all, for recruiters)');
r('post', '/interviews', 'Schedule an interview', { request: json(InterviewBody) });
r('get', '/interviews/{id}', 'One interview (others’ feedback after you give yours)', byId);
r('post', '/interviews/{id}/cancel', 'Cancel an interview', byId);
r('post', '/interviews/{id}/feedback', 'Give your feedback (panel members, once)', withBody(FeedbackBody));
r('get', '/offers', 'Offers');
r('post', '/offers', 'Draft an offer', { request: json(OfferBody) });
r('get', '/offers/{id}', 'One offer', byId);
r('post', '/offers/{id}/submit', 'Ask for approval', byId);
r('post', '/offers/{id}/decision', 'Approve or send back (never your own)', withBody(OfferDecisionBody));
r('post', '/offers/{id}/send', 'Make the letter and email the candidate a link to answer', byId);
r('post', '/offers/{id}/withdraw', 'Withdraw an offer', withBody(WithdrawBody));
r('post', '/offers/{id}/letter-url', 'A 60-second link to the letter', byId);
r(
  'post',
  '/offers/{id}/hire',
  'Create the employee record from an accepted offer (also needs employee.profile.create)',
  withBody(HireBody),
);
r('get', '/interviewer-options', 'People who can sit on an interview panel (names only)');

const SlugParams = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,63}$/) }).strict();
const JobParams = SlugParams.extend({ jobSlug: z.string().regex(/^[a-z0-9-]{1,120}$/) }).strict();
const TokenParams = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{30,60}$/) }).strict();
const p = docAt('/api/v1/public', 'Careers page (public)');
p('get', '/careers/{slug}', 'A company’s open jobs', { request: { params: SlugParams } });
p('get', '/careers/{slug}/jobs/{jobSlug}', 'One job', { request: { params: JobParams } });
p(
  'post',
  '/careers/{slug}/jobs/{jobSlug}/resume-upload-url',
  'A 5-minute link to upload a resume (rate-limited)',
  {
    request: { params: JobParams, ...json(ResumeUploadBody) },
  },
);
p('post', '/careers/{slug}/jobs/{jobSlug}/apply', 'Apply (CAPTCHA, rate-limited)', {
  request: { params: JobParams, ...json(ApplyBody) },
});
p('get', '/offers/{token}', 'An offer, from the link in the candidate’s email', {
  request: { params: TokenParams },
});
p('post', '/offers/{token}/respond', 'Accept or decline an offer', {
  request: { params: TokenParams, ...json(OfferResponseBody) },
});

/** @param {{ access: any, recruitment: any }} deps */
export function recruitmentRouter({ access, recruitment: s }) {
  const r = Router();
  const manage = access.permission('recruitment.manage');
  const approve = access.permission('recruitment.offer.approve');
  const signedIn = access.authenticated();
  const id = validate({ params: IdParams });
  const body = (/** @type {any} */ schema) => validate({ params: IdParams, body: schema });
  r.get('/requisitions', manage, validate({ query: ReqListQuery }), async (req, res) =>
    res.json({ data: await s.requisitions(req.query) }),
  );
  r.post('/requisitions', manage, validate({ body: RequisitionBody }), async (req, res) =>
    res.status(201).json(await s.createRequisition(req.body)),
  );
  r.patch('/requisitions/:id', manage, body(RequisitionPatch), async (req, res) =>
    res.json(await s.updateRequisition(req.params.id, req.body)),
  );
  r.post('/requisitions/:id/submit', manage, id, async (req, res) =>
    res.json(await s.submitRequisition(req.params.id)),
  );
  r.post('/requisitions/:id/decision', approve, body(DecisionBody), async (req, res) =>
    res.json(await s.decideRequisition(req.params.id, req.body)),
  );
  r.post('/requisitions/:id/status', manage, body(ReqStatusBody), async (req, res) =>
    res.json(await s.setRequisitionStatus(req.params.id, req.body.status)),
  );
  r.get('/postings', manage, async (_req, res) => res.json({ data: await s.postings() }));
  r.post('/postings', manage, validate({ body: PostingBody }), async (req, res) =>
    res.status(201).json(await s.createPosting(req.body)),
  );
  r.get('/postings/:id', manage, id, async (req, res) => res.json(await s.posting(req.params.id)));
  r.patch('/postings/:id', manage, body(PostingPatch), async (req, res) =>
    res.json(await s.updatePosting(req.params.id, req.body)),
  );
  r.post('/postings/:id/status', manage, body(PostingStatusBody), async (req, res) =>
    res.json(await s.setPostingStatus(req.params.id, req.body.status)),
  );
  r.get('/postings/:id/board', manage, id, async (req, res) => res.json(await s.board(req.params.id)));
  r.get('/careers-page', manage, async (_req, res) => res.json(await s.careersPage()));
  r.put('/careers-page', manage, validate({ body: CareersPageBody }), async (req, res) =>
    res.json(await s.setCareersPage(req.body)),
  );
  r.get('/candidates', manage, validate({ query: CandidateQuery }), async (req, res) =>
    res.json({ data: await s.candidates(req.query) }),
  );
  r.post('/candidates', manage, validate({ body: ManualCandidateBody }), async (req, res) =>
    res.status(201).json(await s.addCandidate(req.body)),
  );
  r.get('/candidates/:id', manage, id, async (req, res) => res.json(await s.candidate(req.params.id)));
  r.post('/candidates/:id/resume-url', manage, id, async (req, res) =>
    res.set('Cache-Control', 'no-store').json(await s.resumeUrl(req.params.id)),
  );
  r.post('/applications/:id/stage', manage, body(MoveStageBody), async (req, res) =>
    res.json(await s.moveStage(req.params.id, req.body)),
  );
  r.post('/applications/:id/reject', manage, body(RejectBody), async (req, res) =>
    res.json(await s.reject(req.params.id, req.body)),
  );
  r.post('/applications/:id/notes', manage, body(NoteBody), async (req, res) =>
    res.json(await s.addNote(req.params.id, req.body)),
  );
  // Interviewers need no recruitment permission: they see only interviews they are on.
  r.get('/interviewer-options', manage, async (_req, res) =>
    res.json({ data: await s.interviewerOptions() }),
  );
  r.get('/interviews', signedIn, async (_req, res) => res.json({ data: await s.interviews() }));
  r.post('/interviews', manage, validate({ body: InterviewBody }), async (req, res) =>
    res.status(201).json(await s.scheduleInterview(req.body)),
  );
  r.get('/interviews/:id', signedIn, id, async (req, res) => res.json(await s.interview(req.params.id)));
  r.post('/interviews/:id/cancel', manage, id, async (req, res) =>
    res.json(await s.cancelInterview(req.params.id)),
  );
  r.post('/interviews/:id/feedback', signedIn, body(FeedbackBody), async (req, res) =>
    res.status(201).json(await s.giveFeedback(req.params.id, req.body)),
  );
  r.get('/offers', manage, async (_req, res) => res.json({ data: await s.offers() }));
  r.post('/offers', manage, validate({ body: OfferBody }), async (req, res) =>
    res.status(201).json(await s.createOffer(req.body)),
  );
  r.get('/offers/:id', manage, id, async (req, res) => res.json(await s.offer(req.params.id)));
  r.post('/offers/:id/submit', manage, id, async (req, res) => res.json(await s.submitOffer(req.params.id)));
  r.post('/offers/:id/decision', approve, body(OfferDecisionBody), async (req, res) =>
    res.json(await s.decideOffer(req.params.id, req.body)),
  );
  r.post('/offers/:id/send', manage, id, async (req, res) => res.json(await s.sendOffer(req.params.id)));
  r.post('/offers/:id/withdraw', manage, body(WithdrawBody), async (req, res) =>
    res.json(await s.withdrawOffer(req.params.id, req.body)),
  );
  r.post('/offers/:id/letter-url', manage, id, async (req, res) =>
    res.set('Cache-Control', 'no-store').json(await s.letterUrl(req.params.id)),
  );
  // Hiring creates an employee record, so it also needs the right to create employees.
  r.post(
    '/offers/:id/hire',
    manage,
    access.permission('employee.profile.create'),
    body(HireBody),
    async (req, res) => res.status(201).json(await s.hire(req.params.id, req.body)),
  );
  return r;
}

/**
 * Public, unauthenticated routes. Every route is rate-limited per IP; applying also needs the CAPTCHA.
 * @param {{ access: any, careers: any, recruitment: any, redis?: any, limitPerMin?: number }} deps
 */
export function publicRouter({ access, careers, recruitment, redis, limitPerMin = 20 }) {
  const r = Router();
  const open = access.public();
  const limit = (/** @type {string} */ name, n) =>
    redis
      ? ipRateLimit({ redis, name, windowSec: 60, limit: n })
      : (/** @type {any} */ _q, /** @type {any} */ _s, /** @type {any} */ next) => next();
  const reads = limit('careers-read', limitPerMin * 6);
  const writes = limit('careers-write', limitPerMin);
  r.get('/careers/:slug', open, reads, validate({ params: SlugParams }), async (req, res) =>
    res.set('Cache-Control', 'public, max-age=60').json(await careers.page(req.params.slug)),
  );
  r.get('/careers/:slug/jobs/:jobSlug', open, reads, validate({ params: JobParams }), async (req, res) =>
    res
      .set('Cache-Control', 'public, max-age=60')
      .json(await careers.job(req.params.slug, req.params.jobSlug)),
  );
  r.post(
    '/careers/:slug/jobs/:jobSlug/resume-upload-url',
    open,
    writes,
    validate({ params: JobParams, body: ResumeUploadBody }),
    async (req, res) =>
      res
        .set('Cache-Control', 'no-store')
        .json(await careers.uploadUrl(req.params.slug, req.params.jobSlug, req.body)),
  );
  r.post(
    '/careers/:slug/jobs/:jobSlug/apply',
    open,
    writes,
    validate({ params: JobParams, body: ApplyBody }),
    async (req, res) =>
      res.status(202).json(
        await careers.apply(req.params.slug, req.params.jobSlug, req.body, {
          ip: req.ip ?? null,
          requestId: String(req.get('x-request-id') ?? 'public'),
        }),
      ),
  );
  r.get('/offers/:token', open, reads, validate({ params: TokenParams }), async (req, res) =>
    res
      .set('Cache-Control', 'no-store')
      .set('Referrer-Policy', 'no-referrer')
      .json(await recruitment.offerByToken(req.params.token)),
  );
  r.post(
    '/offers/:token/respond',
    open,
    writes,
    validate({ params: TokenParams, body: OfferResponseBody }),
    async (req, res) =>
      res.set('Cache-Control', 'no-store').json(await recruitment.respondByToken(req.params.token, req.body)),
  );
  return r;
}
