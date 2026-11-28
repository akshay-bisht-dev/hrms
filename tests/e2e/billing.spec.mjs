import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { waitForEmail, linkIn, totp } from './helpers.mjs';

const PASSWORD = 'violet-tractor-91-lamp';
const SHOTS = process.env.E2E_SCREENSHOTS;
const VIEW = { viewport: { width: 1280, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 };
test.use(VIEW);
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

/** Registers a company owner, confirms the email and turns on two-step verification. Returns the TOTP secret. */
async function ownerWithMfa(request, page, email, company) {
  const reg = await request.post('/api/v1/auth/register', {
    data: { fullName: 'Owner Person', email, password: PASSWORD, companyName: company, countryCode: 'IN' },
  });
  expect(reg.status()).toBe(202);
  await page.goto(linkIn(await waitForEmail(email, /Confirm your email/), '/verify-email'));
  await expect(page.getByRole('heading', { name: 'Email confirmed' })).toBeVisible();
  const { accessToken } = await (
    await request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  ).json();
  const headers = { Authorization: `Bearer ${accessToken}` };
  const { secret } = await (
    await request.post('/api/v1/auth/mfa/setup', { data: { password: PASSWORD }, headers })
  ).json();
  expect(
    (await request.post('/api/v1/auth/mfa/confirm', { data: { code: totp(secret) }, headers })).ok(),
  ).toBeTruthy();
  return secret;
}

test('billing page and the Super Admin console: suspend a company, it becomes read-only, reactivate it', async ({
  page,
  request,
  browser,
}) => {
  const stamp = Date.now();
  const ownerEmail = `e2e-bill-owner-${stamp}@example.com`;
  const company = `Billing E2E ${stamp}`;
  const opEmail = `e2e-bill-op-${stamp}@example.com`;
  const ownerSecret = await ownerWithMfa(request, page, ownerEmail, company);
  const opSecret = await ownerWithMfa(request, page, opEmail, `Operator Co ${stamp}`);
  // Platform access is granted only from the command line on a trusted machine (there is no API for it).
  execFileSync(
    process.execPath,
    ['--env-file-if-exists=../../.env', 'scripts/platform-admin.mjs', 'grant', opEmail, 'OWNER'],
    { cwd: path.resolve('apps/backend'), stdio: 'pipe' },
  );

  // The owner's billing page: a free trial, plans with per-employee prices, online payment not set up locally.
  await page.goto('/login');
  await page.getByLabel('Work email').fill(ownerEmail);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Authentication code').fill(totp(ownerSecret, 1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Billing' }).click();
  await expect(page.getByRole('heading', { name: 'Billing' })).toBeVisible();
  await expect(page.getByText('Free trial')).toBeVisible();
  await expect(page.getByText('Online payment is not set up yet')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Choose a plan' })).toBeVisible();
  await expect(page.getByText(/per employee per month/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Subscribe to/ }).first()).toBeDisabled();
  await shot(page, 'billing-page');

  // The operator signs in to the console (password and code every time) and finds the company.
  const opCtx = await browser.newContext(VIEW);
  const op = await opCtx.newPage();
  await op.goto('/platform');
  await op.getByLabel('Work email').fill(opEmail);
  await op.getByLabel('Password').fill(PASSWORD);
  await op.getByLabel('Two-step code').fill(totp(opSecret, 1));
  await op.getByRole('button', { name: 'Sign in' }).click();
  await expect(op.getByRole('heading', { name: 'Companies' })).toBeVisible();
  await op.getByLabel('Search by name').fill(company);
  await op.getByRole('button', { name: 'Apply' }).click();
  await op.getByRole('button', { name: company }).click();
  await expect(op.getByText('Company data (people, pay, screenshots) is never shown here')).toBeVisible();
  await op.getByLabel('Reason').fill(`E2E fraud review ${stamp}`);
  await op.getByRole('button', { name: 'Suspend' }).click();
  await expect(op.getByText('The company is suspended.')).toBeVisible();
  await shot(op, 'platform-console');

  // The company sees why and can still read (writes answer 402: covered by the API tests).
  await page.reload();
  await expect(page.getByText('This company is suspended')).toBeVisible();
  await expect(page.getByText('Suspended', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Organization' }).click();
  await expect(page.getByRole('heading', { name: /Organization/ })).toBeVisible();

  // Reactivated with a short trial: the banner now says when the trial ends.
  await op.getByLabel('Reason').fill(`E2E review cleared ${stamp}`);
  await op.getByRole('button', { name: 'Reactivate' }).click();
  await expect(op.getByText('The company is active again.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Your free trial ends on')).toBeVisible();
  await expect(page.getByText('This company is suspended')).toHaveCount(0);

  // Every action is in the platform audit log.
  await op.getByRole('button', { name: 'Audit log' }).click();
  await expect(op.getByText(`platform.tenant_suspended · E2E fraud review ${stamp}`)).toBeVisible();
  await expect(op.getByText(`platform.tenant_reactivated · E2E review cleared ${stamp}`)).toBeVisible();

  // Signing out of the console forgets the token.
  await op.getByRole('button', { name: 'Sign out' }).click();
  await expect(op.getByRole('heading', { name: 'Platform sign-in' })).toBeVisible();
  await opCtx.close();
});
