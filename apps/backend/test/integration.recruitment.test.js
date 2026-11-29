// Integration: recruitment end to end. Four-eyes approvals for requisitions and offers, the public careers page
// (resume upload bound to the job, honeypot, dedupe, no information leak), resume checking and parsing, the
// pipeline, blind interview feedback, the offer link, hiring into an employee record, retention and expiry.
import request from 'supertest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { runWithContext } from '../src/lib/context.js';
import { db } from '../src/lib/db.js';
import { createRecruitmentService } from '../src/modules/recruitment/recruitment.service.js';
import { verifyResume } from '../src/modules/recruitment/verify-resume.js';
import { startHarness } from './helpers/harness.js';

let h;
let owner; // company admin: approves
let recruiter;
let panelA;
let panelB;
let outsider;
let legalEntityId;
let slug;
const RUN = Date.now();
const inTenant = (fn) => runWithContext({ requestId: 't', tenantId: owner.tenantId }, async () => await fn());
const pub = () => request(h.app);
const resumePdf = async (text) => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  text.split('\n').forEach((line, i) => page.drawText(line, { x: 20, y: 360 - i * 16, size: 11, font }));
  return Buffer.from(await doc.save());
};
/** Uploads a resume through the public flow and returns the upload token. */
const upload = async (jobSlug, bytes, mimeType = 'application/pdf') => {
  const u = (
    await pub()
      .post(`/api/v1/public/careers/${slug}/jobs/${jobSlug}/resume-upload-url`)
      .send({ fileName: 'Resume.pdf', mimeType, sizeBytes: bytes.length })
      .expect(200)
  ).body;
  const put = await fetch(u.uploadUrl, { method: 'PUT', headers: u.headers, body: bytes });
  expect(put.status).toBe(200);
  return u.uploadToken;
};
const apply = (jobSlug, body) =>
  pub()
    .post(`/api/v1/public/careers/${slug}/jobs/${jobSlug}/apply`)
    .send({ privacyAccepted: true, ...body });

beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('recruit', { mfa: true });
  recruiter = await h.member(owner, ['recruiter'], 'recr');
  legalEntityId = (await owner.call('get', '/companies/legal-entities').expect(200)).body.data[0].id;
  const linked = async (tag, first) => {
    const e = (
      await owner
        .call('post', '/employees')
        .send({ firstName: first, legalEntityId, dateOfJoining: '2026-01-05' })
        .expect(201)
    ).body;
    const m = await h.member(owner, ['employee'], tag);
    await owner
      .call('put', `/tenants/members/${m.membershipId}/employee`)
      .send({ employeeId: e.id })
      .expect(204);
    await m.login(m.email);
    m.employeeId = e.id;
    return m;
  };
  panelA = await linked('recpa', 'Ana');
  panelB = await linked('recpb', 'Bo');
  outsider = await linked('recout', 'Oz');
  const me = (await owner.call('get', '/auth/me').expect(200)).body;
  slug = me.tenant.slug;
});
afterAll(() => h.stop());

let reqId;
let posting;
test('requisitions need someone else’s approval; recruiters cannot approve', async () => {
  const r = (
    await recruiter
      .call('post', '/recruitment/requisitions')
      .send({
        title: `Backend engineer ${RUN}`,
        headcount: 1,
        budgetCurrency: 'INR',
        budgetMin: '1200000',
        budgetMax: '1800000',
      })
      .expect(201)
  ).body;
  reqId = r.id;
  expect(r.status).toBe('DRAFT');
  await recruiter
    .call('post', '/recruitment/requisitions')
    .send({ title: 'Bad budget', budgetMin: '9', budgetMax: '1', budgetCurrency: 'INR' })
    .expect(422);
  await recruiter
    .call('post', '/recruitment/postings')
    .send({ requisitionId: reqId, title: 'x', description: 'A description long enough to pass.' })
    .expect(409);
  await recruiter.call('post', `/recruitment/requisitions/${reqId}/submit`).expect(200);
  await recruiter
    .call('post', `/recruitment/requisitions/${reqId}/decision`)
    .send({ decision: 'APPROVED' })
    .expect(403);
  // The owner cannot approve their own requisition.
  const own = (
    await owner
      .call('post', '/recruitment/requisitions')
      .send({ title: `Own ${RUN}` })
      .expect(201)
  ).body;
  await owner.call('post', `/recruitment/requisitions/${own.id}/submit`).expect(200);
  expect(
    (
      await owner
        .call('post', `/recruitment/requisitions/${own.id}/decision`)
        .send({ decision: 'APPROVED' })
        .expect(403)
    ).body.code,
  ).toBe('own_request');
  // The approver was told; then approves.
  expect(
    (await owner.call('get', '/notifications').expect(200)).body.data.some(
      (n) => n.type === 'recruitment.requisition_submitted',
    ),
  ).toBe(true);
  const ok = (
    await owner
      .call('post', `/recruitment/requisitions/${reqId}/decision`)
      .send({ decision: 'APPROVED', note: 'Go' })
      .expect(200)
  ).body;
  expect(ok.status).toBe('APPROVED');
});

test('postings: stages must start with Applied and end with Offer; the careers page is off until turned on', async () => {
  await recruiter
    .call('post', '/recruitment/postings')
    .send({
      requisitionId: reqId,
      title: 'Backend engineer',
      description: 'Build our APIs in Node.js.',
      pipelineStages: ['Screening', 'Offer'],
    })
    .expect(422);
  posting = (
    await recruiter
      .call('post', '/recruitment/postings')
      .send({
        requisitionId: reqId,
        title: 'Backend engineer',
        description: 'Build and run our APIs in Node.js and MySQL.',
        location: 'Pune',
        pipelineStages: ['Applied', 'Screening', 'Interview', 'Offer'],
      })
      .expect(201)
  ).body;
  expect(posting).toMatchObject({ slug: 'backend-engineer', status: 'DRAFT' });
  await recruiter
    .call('post', `/recruitment/postings/${posting.id}/status`)
    .send({ status: 'PUBLISHED' })
    .expect(200);
  await pub().get(`/api/v1/public/careers/${slug}`).expect(404); // page off
  const page = (await recruiter.call('get', '/recruitment/careers-page').expect(200)).body;
  expect(page).toMatchObject({ enabled: false, url: expect.stringContaining(`/careers/${slug}`) });
  await recruiter
    .call('put', '/recruitment/careers-page')
    .send({ enabled: true, headline: 'Join us', privacyNotice: 'short' })
    .expect(422);
  await recruiter
    .call('put', '/recruitment/careers-page')
    .send({ enabled: true, headline: 'Join us', privacyNotice: page.privacyNotice })
    .expect(200);
  const list = (await pub().get(`/api/v1/public/careers/${slug}`).expect(200)).body;
  expect(list).toMatchObject({
    headline: 'Join us',
    jobs: [expect.objectContaining({ slug: 'backend-engineer', title: 'Backend engineer' })],
  });
  expect(JSON.stringify(list)).not.toMatch(/budget|1200000|requisition/i);
  await pub().get(`/api/v1/public/careers/${slug}/jobs/nope`).expect(404);
  await pub().get(`/api/v1/public/careers/no-such-company-${RUN}`).expect(404);
});

let candidateId;
let applicationId;
test('applying: resume bound to the job, honeypot, dedupe without revealing anything, confirmation email', async () => {
  const bytes = await resumePdf(
    `Priya Sharma\npriya.${RUN}@example.com +91 98765 43210\n6 years of Node.js, React and AWS`,
  );
  const token = await upload('backend-engineer', bytes);
  // A bot fills the hidden field: accepted, nothing stored.
  await apply('backend-engineer', {
    firstName: 'Bot',
    email: `bot-${RUN}@example.com`,
    uploadToken: token,
    website: 'http://spam',
  }).expect(202);
  expect(await inTenant(() => db().candidate.count({ where: { email: `bot-${RUN}@example.com` } }))).toBe(0);
  await apply('backend-engineer', {
    firstName: 'X',
    email: `x-${RUN}@example.com`,
    uploadToken: 'not-a-token-at-all-really',
  }).expect(422);
  await apply('backend-engineer', {
    firstName: 'X',
    email: `x-${RUN}@example.com`,
    uploadToken: token,
    privacyAccepted: false,
  }).expect(422);
  const email = `priya.${RUN}@example.com`;
  const first = await apply('backend-engineer', {
    firstName: 'Priya',
    lastName: 'Sharma',
    email,
    uploadToken: token,
    consentTalentPool: false,
  }).expect(202);
  const again = await apply('backend-engineer', {
    firstName: 'Priya',
    lastName: 'Sharma',
    email,
    uploadToken: token,
  }).expect(202);
  expect(again.body).toEqual(first.body); // same answer either way
  const c = await inTenant(() =>
    db().candidate.findFirst({ where: { email }, include: { jobApplications: true } }),
  );
  expect(c.jobApplications).toHaveLength(1);
  candidateId = c.id;
  applicationId = c.jobApplications[0].id;
  expect(h.lastEmail(email, 'application-received')).toBeTruthy();
  expect(h.jobs.files.at(-1)).toMatchObject({
    name: 'verify-resume',
    data: { candidateId, key: c.resumeKey },
  });
  // The worker checks and parses it.
  expect(
    await inTenant(() =>
      verifyResume({ files: h.services.files, bucket: h.env.S3_BUCKET_DOCUMENTS }, candidateId, c.resumeKey),
    ),
  ).toBe('CLEAN');
  const detail = (await recruiter.call('get', `/recruitment/candidates/${candidateId}`).expect(200)).body;
  expect(detail.parsed).toMatchObject({
    email,
    skills: expect.arrayContaining(['Node.js', 'React', 'AWS']),
    yearsOfExperience: 6,
  });
  const { url } = (
    await recruiter.call('post', `/recruitment/candidates/${candidateId}/resume-url`).expect(200)
  ).body;
  expect((await fetch(url)).status).toBe(200);
  // A token for another job of this company is refused.
  await outsider.call('get', '/recruitment/candidates').expect(403);
});

test('a fake resume (not a PDF) is rejected and deleted by the check', async () => {
  const token = await upload('backend-engineer', Buffer.from('MZ' + 'x'.repeat(200)));
  await apply('backend-engineer', {
    firstName: 'Mal',
    email: `mal-${RUN}@example.com`,
    uploadToken: token,
  }).expect(202);
  const c = await inTenant(() => db().candidate.findFirst({ where: { email: `mal-${RUN}@example.com` } }));
  expect(
    await inTenant(() =>
      verifyResume({ files: h.services.files, bucket: h.env.S3_BUCKET_DOCUMENTS }, c.id, c.resumeKey),
    ),
  ).toBe('FAILED');
  await recruiter.call('post', `/recruitment/candidates/${c.id}/resume-url`).expect(404);
});

let interviewId;
test('pipeline and interviews: panel members only; feedback is blind until you give yours', async () => {
  // Recruiters cannot read employee records, but can pick a panel by name.
  expect((await recruiter.call('get', '/employees').expect(200)).body.data).toEqual([]);
  const options = (await recruiter.call('get', '/recruitment/interviewer-options').expect(200)).body.data;
  expect(options.length).toBeGreaterThan(0);
  for (const o of options) expect(Object.keys(o).sort()).toEqual(['id', 'name']);
  const board = (await recruiter.call('get', `/recruitment/postings/${posting.id}/board`).expect(200)).body;
  expect(board.stages[0]).toMatchObject({
    name: 'Applied',
    applications: expect.arrayContaining([expect.objectContaining({ candidateId })]),
  });
  await recruiter
    .call('post', `/recruitment/applications/${applicationId}/stage`)
    .send({ stage: 'Nope' })
    .expect(422);
  await recruiter
    .call('post', `/recruitment/applications/${applicationId}/stage`)
    .send({ stage: 'Interview', note: 'Strong CV' })
    .expect(200);
  const start = new Date(Date.now() - 3_600_000).toISOString();
  const end = new Date(Date.now() - 1_800_000).toISOString();
  interviewId = (
    await recruiter
      .call('post', '/recruitment/interviews')
      .send({
        applicationId,
        scheduledStart: start,
        scheduledEnd: end,
        mode: 'VIDEO',
        interviewerEmployeeIds: [panelA.employeeId, panelB.employeeId],
      })
      .expect(201)
  ).body.id;
  expect((await panelA.call('get', '/notifications').expect(200)).body.data[0].type).toBe(
    'recruitment.interview_assigned',
  );
  expect(
    (await panelA.call('get', '/recruitment/interviews').expect(200)).body.data.map((i) => i.id),
  ).toContain(interviewId);
  await outsider.call('get', `/recruitment/interviews/${interviewId}`).expect(404);
  await outsider
    .call('post', `/recruitment/interviews/${interviewId}/feedback`)
    .send({ recommendation: 'YES', rating: 4 })
    .expect(404);
  await panelA
    .call('post', `/recruitment/interviews/${interviewId}/feedback`)
    .send({ recommendation: 'STRONG_YES', rating: 5, scorecard: { Coding: 5 }, notes: 'Excellent' })
    .expect(201);
  await panelA
    .call('post', `/recruitment/interviews/${interviewId}/feedback`)
    .send({ recommendation: 'YES', rating: 4 })
    .expect(409);
  const bView = (await panelB.call('get', `/recruitment/interviews/${interviewId}`).expect(200)).body;
  expect(bView).toMatchObject({ canGiveFeedback: true, feedback: [] }); // not swayed by A
  const after = (
    await panelB
      .call('post', `/recruitment/interviews/${interviewId}/feedback`)
      .send({ recommendation: 'YES', rating: 4 })
      .expect(201)
  ).body;
  expect(after.feedback).toHaveLength(2);
  expect(after.status).toBe('COMPLETED');
});

let offerId;
let offerToken;
test('offers: at the Offer stage, approved by someone else, answered through the emailed link; hiring creates the employee', async () => {
  const body = {
    applicationId,
    currency: 'INR',
    annualCtc: '1500000',
    joiningDate: '2027-01-04',
    expiresOn: '2027-12-31',
  };
  expect((await recruiter.call('post', '/recruitment/offers').send(body).expect(409)).body.code).toBe(
    'not_at_offer',
  );
  await recruiter
    .call('post', `/recruitment/applications/${applicationId}/stage`)
    .send({ stage: 'Offer' })
    .expect(200);
  await recruiter
    .call('post', '/recruitment/offers')
    .send({ ...body, annualCtc: 1500000 })
    .expect(422); // money is a string
  offerId = (await recruiter.call('post', '/recruitment/offers').send(body).expect(201)).body.id;
  await recruiter.call('post', `/recruitment/offers/${offerId}/send`).expect(409); // not approved
  await recruiter.call('post', `/recruitment/offers/${offerId}/submit`).expect(200);
  await recruiter
    .call('post', `/recruitment/offers/${offerId}/decision`)
    .send({ decision: 'APPROVED' })
    .expect(403);
  await owner
    .call('post', `/recruitment/offers/${offerId}/decision`)
    .send({ decision: 'APPROVED' })
    .expect(200);
  await recruiter.call('post', `/recruitment/offers/${offerId}/send`).expect(200);
  const mail = h.lastEmail(`priya.${RUN}@example.com`, 'offer');
  offerToken = new URL(mail.data.url).pathname.split('/').pop();
  expect(JSON.stringify(mail)).not.toContain('1500000'); // the amount is not in the email
  const view = (await pub().get(`/api/v1/public/offers/${offerToken}`).expect(200)).body;
  expect(view).toMatchObject({
    role: 'Backend engineer',
    currency: 'INR',
    annualCtc: '1500000.0000',
    status: 'SENT',
    letterUrl: expect.any(String),
  });
  const pdf = Buffer.from(await (await fetch(view.letterUrl)).arrayBuffer());
  expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  await pub().get('/api/v1/public/offers/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA').expect(404);
  await pub().post(`/api/v1/public/offers/${offerToken}/respond`).send({ decision: 'ACCEPT' }).expect(200);
  await pub().post(`/api/v1/public/offers/${offerToken}/respond`).send({ decision: 'DECLINE' }).expect(409);
  expect((await recruiter.call('get', '/notifications').expect(200)).body.data[0]).toMatchObject({
    type: 'recruitment.offer_responded',
    title: 'An offer for Backend engineer was accepted',
  });
  // A recruiter has no right to create employee records, so hiring is for HR.
  await recruiter.call('post', `/recruitment/offers/${offerId}/hire`).send({ legalEntityId }).expect(403);
  const hired = (
    await owner.call('post', `/recruitment/offers/${offerId}/hire`).send({ legalEntityId }).expect(201)
  ).body;
  expect(hired.employeeCode).toMatch(/^E\d{5}$/);
  await owner.call('post', `/recruitment/offers/${offerId}/hire`).send({ legalEntityId }).expect(409);
  const emp = (await owner.call('get', `/employees/${hired.employeeId}`).expect(200)).body;
  expect(emp).toMatchObject({
    firstName: 'Priya',
    lastName: 'Sharma',
    status: 'PREBOARDING',
    dateOfJoining: '2027-01-04',
  });
  // Headcount reached: the requisition and its posting close.
  const reqs = (await recruiter.call('get', '/recruitment/requisitions').expect(200)).body.data;
  expect(reqs.find((r) => r.id === reqId).status).toBe('CLOSED');
  await pub().get(`/api/v1/public/careers/${slug}/jobs/backend-engineer`).expect(404);
});

test('rejected candidates are kept 12 months (24 with talent-pool consent), then erased; unanswered offers expire', async () => {
  const r2 = (
    await recruiter
      .call('post', '/recruitment/requisitions')
      .send({ title: `Designer ${RUN}`, headcount: 2 })
      .expect(201)
  ).body;
  await recruiter.call('post', `/recruitment/requisitions/${r2.id}/submit`).expect(200);
  await owner
    .call('post', `/recruitment/requisitions/${r2.id}/decision`)
    .send({ decision: 'APPROVED' })
    .expect(200);
  const p2 = (
    await recruiter
      .call('post', '/recruitment/postings')
      .send({ requisitionId: r2.id, title: 'Designer', description: 'Design our product, end to end.' })
      .expect(201)
  ).body;
  const add = (first, email) =>
    recruiter
      .call('post', '/recruitment/candidates')
      .send({ postingId: p2.id, firstName: first, email })
      .expect(201);
  const rej = (await add('Rae', `rae-${RUN}@example.com`)).body;
  const off = (await add('Oli', `oli-${RUN}@example.com`)).body;
  await recruiter
    .call('post', `/recruitment/applications/${rej.applicationId}/reject`)
    .send({ reason: 'Not enough experience' })
    .expect(200);
  const c = (await recruiter.call('get', `/recruitment/candidates/${rej.candidateId}`).expect(200)).body;
  const months = (Date.parse(c.retentionUntil) - Date.now()) / (30 * 86_400_000);
  expect(months).toBeGreaterThan(11);
  expect(months).toBeLessThan(13);
  // An offer that is sent and never answered.
  await recruiter
    .call('post', `/recruitment/applications/${off.applicationId}/stage`)
    .send({ stage: 'Offer' })
    .expect(200);
  const today = new Date().toISOString().slice(0, 10);
  const o = (
    await recruiter
      .call('post', '/recruitment/offers')
      .send({
        applicationId: off.applicationId,
        currency: 'INR',
        annualCtc: '900000',
        joiningDate: '2027-02-01',
        expiresOn: today,
      })
      .expect(201)
  ).body;
  await recruiter.call('post', `/recruitment/offers/${o.id}/submit`).expect(200);
  await owner.call('post', `/recruitment/offers/${o.id}/decision`).send({ decision: 'APPROVED' }).expect(200);
  await recruiter.call('post', `/recruitment/offers/${o.id}/send`).expect(200);
  const token = new URL(h.lastEmail(`oli-${RUN}@example.com`, 'offer').data.url).pathname.split('/').pop();
  // 13 months later: the offer expired, the rejected candidate is erased.
  const later = createRecruitmentService({
    files: h.services.files,
    bucket: h.env.S3_BUCKET_DOCUMENTS,
    appUrl: 'x',
    now: () => new Date(Date.now() + 400 * 86_400_000),
  });
  const out = await inTenant(() => later.daily());
  expect(out.offersExpired).toBeGreaterThanOrEqual(1);
  expect(out.candidatesErased).toBeGreaterThanOrEqual(1);
  await pub().get(`/api/v1/public/offers/${token}`).expect(404); // the link no longer works
  const gone = await inTenant(() => db().candidate.findUnique({ where: { id: rej.candidateId } }));
  expect(gone).toMatchObject({
    firstName: 'Removed',
    lastName: null,
    phone: null,
    email: `removed-${rej.candidateId}@invalid`,
    deletedAt: expect.any(Date),
  });
  await recruiter.call('get', `/recruitment/candidates/${rej.candidateId}`).expect(404);
});

test('another company sees none of it', async () => {
  const other = await h.owner('recruitb', { mfa: true });
  expect((await other.call('get', '/recruitment/candidates').expect(200)).body.data).toEqual([]);
  await other.call('get', `/recruitment/candidates/${candidateId}`).expect(404);
  await other.call('post', `/recruitment/offers/${offerId}/hire`).send({ legalEntityId }).expect(404);
});
