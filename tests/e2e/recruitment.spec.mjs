import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { waitForEmail, linkIn, totp } from './helpers.mjs';

const PASSWORD = 'violet-tractor-91-lamp';
const SHOTS = process.env.E2E_SCREENSHOTS;
const VIEW = { viewport: { width: 1280, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 };
test.use(VIEW);
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const localInput = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const ymd = (d) => localInput(d).slice(0, 10);

async function signIn(page, email, mfaSecret) {
  await page.goto('/login');
  await page.getByLabel('Work email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (mfaSecret) {
    await page.getByLabel('Authentication code', { exact: true }).fill(totp(mfaSecret, 1));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await expect(
    page
      .getByRole('link', { name: 'My profile' })
      .or(page.getByRole('link', { name: 'My interviews' }))
      .first(),
  ).toBeVisible();
}
async function join(browser, email, name) {
  const ctx = await browser.newContext(VIEW);
  const page = await ctx.newPage();
  await page.goto(linkIn(await waitForEmail(email, /invited to/), '/accept-invite'));
  await page.getByLabel('Your name', { exact: true }).fill(name);
  await page.getByLabel('Choose a password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.getByText(/You've joined/)).toBeVisible();
  await signIn(page, email);
  return { ctx, page };
}
const resumePdf = async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([400, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  ['Priya Sharma', 'Backend engineer', 'Skills: Node.js, MySQL, Redis', '6 years of experience'].forEach(
    (line, i) => p.drawText(line, { x: 20, y: 360 - i * 18, size: 12, font }),
  );
  return Buffer.from(await doc.save());
};

test('a recruiter hires through the careers page: approvals by someone else, blind feedback, offer link, employee record', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const owner = `e2e-rec-hr-${stamp}@example.com`;
  const company = `Hiring E2E ${stamp}`;
  expect(
    (
      await request.post('/api/v1/auth/register', {
        data: {
          fullName: 'Hema HR',
          email: owner,
          password: PASSWORD,
          companyName: company,
          countryCode: 'IN',
        },
      })
    ).status(),
  ).toBe(202);
  await page.goto(linkIn(await waitForEmail(owner, /Confirm your email/), '/verify-email'));
  await expect(page.getByRole('heading', { name: 'Email confirmed' })).toBeVisible();
  const { accessToken } = await (
    await request.post('/api/v1/auth/login', { data: { email: owner, password: PASSWORD } })
  ).json();
  const bearer = { Authorization: `Bearer ${accessToken}` };
  const { secret } = await (
    await request.post('/api/v1/auth/mfa/setup', { data: { password: PASSWORD }, headers: bearer })
  ).json();
  const verified = await (
    await request.post('/api/v1/auth/mfa/confirm', { data: { code: totp(secret) }, headers: bearer })
  ).json();
  const headers = { Authorization: `Bearer ${verified.accessToken}` };
  const api = async (path, data) => {
    const res = await request.post(path, { data, headers });
    expect(res.ok(), `${path} → ${res.status()} ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const legalEntity = (await (await request.get('/api/v1/companies/legal-entities', { headers })).json())
    .data[0];
  const roles = (await (await request.get('/api/v1/tenants/roles', { headers })).json()).data;
  const roleId = (key) => roles.find((r) => r.systemKey === key).id;
  const recruiterEmail = `e2e-rec-recruiter-${stamp}@example.com`;
  const panelEmail = `e2e-rec-panel-${stamp}@example.com`;
  const candidateEmail = `e2e-rec-cand-${stamp}@example.com`;
  const ira = await api('/api/v1/employees', {
    firstName: 'Ira',
    lastName: 'Menon',
    workEmail: panelEmail,
    legalEntityId: legalEntity.id,
    dateOfJoining: '2025-04-01',
  });
  await api('/api/v1/tenants/invitations', {
    email: panelEmail,
    roleIds: [roleId('employee')],
    employeeId: ira.id,
  });
  await api('/api/v1/tenants/invitations', { email: recruiterEmail, roleIds: [roleId('recruiter')] });

  // The recruiter asks for headcount.
  const { ctx: rctx, page: rec } = await join(browser, recruiterEmail, 'Rohan Recruiter');
  await rec.getByRole('link', { name: 'Recruitment' }).click();
  await expect(rec.getByRole('heading', { name: 'Requisitions' })).toBeVisible();
  await rec.getByLabel('Role', { exact: true }).fill('Backend engineer');
  await rec.getByLabel('Location', { exact: true }).fill('Bengaluru');
  await rec
    .getByLabel('Why this role is needed', { exact: true })
    .fill('The platform team needs another engineer.');
  await rec.getByRole('button', { name: 'Save draft' }).click();
  await expect(rec.getByText('Requisition saved as a draft')).toBeVisible();
  await rec.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(rec.getByText('Waiting for approval')).toBeVisible();
  // Recruiters cannot approve anything, their own least of all.
  await expect(rec.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  // HR approves it.
  await signIn(page, owner, secret);
  await page.goto('/recruitment/requisitions');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();

  // The recruiter posts the job and turns on the careers page.
  await rec.getByRole('link', { name: 'Jobs', exact: true }).click();
  await rec.getByLabel('Approved requisition', { exact: true }).selectOption({ label: 'Backend engineer' });
  await expect(rec.getByLabel('Job title', { exact: true })).toHaveValue('Backend engineer');
  await rec
    .getByLabel('Job description', { exact: true })
    .fill('Build and run the APIs our customers rely on. Node.js and MySQL.');
  await rec.getByRole('button', { name: 'Create job' }).click();
  await expect(rec.getByText('Job created as a draft')).toBeVisible();
  await rec.getByRole('button', { name: 'Publish' }).click();
  await expect(rec.getByText('Published', { exact: true })).toBeVisible();
  await rec.getByRole('link', { name: 'Careers page settings' }).click();
  await expect(rec.getByRole('heading', { name: 'Careers page' })).toBeVisible();
  await rec.getByLabel('Show the careers page', { exact: true }).check();
  await rec.getByLabel('Headline', { exact: true }).fill(`Build with ${company}`);
  await rec.getByRole('button', { name: 'Save' }).click();
  await expect(rec.getByText('Careers page saved.')).toBeVisible();
  const careersUrl = await rec.getByRole('link', { name: /\/careers\// }).textContent();
  const careersPath = new URL(careersUrl).pathname;

  // A candidate applies from the public page, without an account.
  const cctx = await browser.newContext(VIEW);
  const cand = await cctx.newPage();
  await cand.goto(careersPath);
  await expect(cand.getByRole('heading', { name: `Build with ${company}` })).toBeVisible();
  await cand.getByRole('link', { name: 'Backend engineer' }).click();
  await expect(cand.getByRole('heading', { name: 'Backend engineer' })).toBeVisible();
  await cand.getByLabel('First name', { exact: true }).fill('Priya');
  await cand.getByLabel('Last name', { exact: true }).fill('Sharma');
  await cand.getByLabel('Email', { exact: true }).fill(candidateEmail);
  await cand
    .getByLabel('Resume', { exact: true })
    .setInputFiles({ name: 'Priya-Sharma.pdf', mimeType: 'application/pdf', buffer: await resumePdf() });
  await cand.getByLabel(/I have read how my information is used/).check();
  await shot(cand, 'careers-apply');
  await cand.getByRole('button', { name: 'Send application' }).click();
  await expect(cand.getByText(`Thank you. ${company} has your application`)).toBeVisible();
  await waitForEmail(candidateEmail, /We received your application/);

  // The recruiter finds them on the board; the resume was checked and parsed by the worker.
  await rec.goto('/recruitment/jobs');
  await rec.getByRole('link', { name: 'Backend engineer' }).click();
  await expect(rec.getByRole('region', { name: 'Applied' }).getByText('Priya Sharma')).toBeVisible();
  await shot(rec, 'recruitment-board');
  await rec.getByRole('link', { name: /Priya Sharma/ }).click();
  await expect(rec.getByRole('heading', { name: 'Priya Sharma' })).toBeVisible();
  await expect(async () => {
    await rec.reload();
    await expect(rec.getByRole('button', { name: 'Open resume' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(rec.getByText(/Skills: .*Node\.js/)).toBeVisible();
  await rec.getByLabel('Stage', { exact: true }).selectOption('Interview');
  await expect(rec.getByLabel('Stage', { exact: true })).toHaveValue('Interview');
  await rec.getByText('Schedule an interview').click();
  const start = new Date(Date.now() - 2 * 3_600_000);
  await rec.getByLabel('Starts', { exact: true }).fill(localInput(start));
  await rec.getByLabel('Ends', { exact: true }).fill(localInput(new Date(start.getTime() + 3_600_000)));
  await rec.getByLabel('Interview panel', { exact: true }).selectOption({ label: 'Ira Menon' });
  await rec.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(rec.getByRole('link', { name: 'Round 1' })).toBeVisible();

  // The interviewer gives feedback without seeing anyone else's.
  const { ctx: ictx, page: ira2 } = await join(browser, panelEmail, 'Ira Menon');
  await ira2.getByRole('link', { name: 'My interviews' }).click();
  await expect(ira2.getByText('Your feedback is due')).toBeVisible();
  await expect(ira2.getByRole('link', { name: 'Requisitions' })).toHaveCount(0);
  await ira2.getByRole('link', { name: /Priya Sharma · Backend engineer/ }).click();
  await expect(
    ira2.getByText("You will see the other interviewers' feedback after you submit your own."),
  ).toBeVisible();
  await ira2.getByLabel('Recommendation', { exact: true }).selectOption('STRONG_YES');
  await ira2.getByLabel('Rating (1–5)', { exact: true }).selectOption('5');
  await ira2.getByLabel('Notes', { exact: true }).fill('Clear on trade-offs; strong with MySQL.');
  await ira2.getByRole('button', { name: 'Submit feedback' }).click();
  await expect(ira2.getByText('Feedback submitted.')).toBeVisible();
  await expect(ira2.getByText('Ira Menon · Strong yes · 5/5')).toBeVisible();
  await ictx.close();

  // The recruiter moves them to Offer and drafts it; HR approves; the recruiter sends it.
  await rec.reload();
  await rec.getByLabel('Stage', { exact: true }).selectOption('Offer');
  await expect(rec.getByText('Draft an offer')).toBeVisible();
  await rec.getByLabel('Annual pay (CTC)', { exact: true }).fill('1800000.00');
  await rec.getByLabel('Joining date', { exact: true }).fill(ymd(new Date(Date.now() + 30 * 86_400_000)));
  await rec.getByLabel('Answer by', { exact: true }).fill(ymd(new Date(Date.now() + 7 * 86_400_000)));
  await rec.getByRole('button', { name: 'Save offer draft' }).click();
  await expect(rec.getByText('Offer:')).toBeVisible();
  await rec.getByRole('link', { name: 'Offers', exact: true }).first().click();
  await rec.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(rec.getByText('Waiting for approval')).toBeVisible();
  await expect(rec.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await page.goto('/recruitment/offers');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();
  await rec.reload();
  await rec.getByRole('button', { name: 'Send to candidate' }).click();
  await expect(rec.getByText('Sent', { exact: true })).toBeVisible();
  // Recruiters do not create employee records.
  await expect(rec.getByRole('button', { name: 'Create employee' })).toHaveCount(0);
  await shot(rec, 'recruitment-offers');

  // The candidate answers through the personal link in their email.
  const offerMail = await waitForEmail(candidateEmail, new RegExp(`Your offer from ${company}`));
  expect(offerMail).not.toMatch(/1800000|18,00,000|1,800,000/); // pay stays out of the email
  await cand.goto(linkIn(offerMail, '/offer/'));
  await expect(cand.getByRole('heading', { name: 'Your offer: Backend engineer' })).toBeVisible();
  await expect(cand.getByRole('link', { name: 'Download offer letter' })).toBeVisible();
  await shot(cand, 'offer-link');
  await cand.getByRole('button', { name: 'Accept the offer' }).click();
  await expect(cand.getByText(`You accepted this offer. ${company} will contact you`)).toBeVisible();
  await cctx.close();

  // HR turns the accepted offer into an employee record.
  await page.reload();
  await expect(page.getByText('Accepted', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Create employee' }).click();
  await expect(page.getByText(/Employee E\d{5} created from the accepted offer/)).toBeVisible();
  await page.getByRole('link', { name: 'Open their profile' }).click();
  await expect(page.getByRole('heading', { name: /Priya Sharma/ })).toBeVisible();
  await rctx.close();
});
