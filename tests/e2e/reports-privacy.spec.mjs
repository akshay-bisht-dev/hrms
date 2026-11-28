import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { waitForEmail, linkIn, totp } from './helpers.mjs';

const PASSWORD = 'violet-tractor-91-lamp';
const SHOTS = process.env.E2E_SCREENSHOTS;
const VIEW = { viewport: { width: 1280, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 };
test.use(VIEW);
const shot = async (page, name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

test('HR exports a report and downloads it; an employee asks for a copy of their data and downloads it', async ({
  page,
  request,
  browser,
}) => {
  const stamp = Date.now();
  const owner = `e2e-rep-hr-${stamp}@example.com`;
  const company = `Reports E2E ${stamp}`;
  expect(
    (
      await request.post('/api/v1/auth/register', {
        data: {
          fullName: 'Hira HR',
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
  const { secret } = await (
    await request.post('/api/v1/auth/mfa/setup', {
      data: { password: PASSWORD },
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  ).json();
  const verified = await (
    await request.post('/api/v1/auth/mfa/confirm', {
      data: { code: totp(secret) },
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  ).json();
  const headers = { Authorization: `Bearer ${verified.accessToken}` };
  const legalEntity = (await (await request.get('/api/v1/companies/legal-entities', { headers })).json())
    .data[0];
  const empEmail = `e2e-rep-emp-${stamp}@example.com`;
  const emp = await (
    await request.post('/api/v1/employees', {
      headers,
      data: {
        firstName: 'Nila',
        lastName: 'Rao',
        workEmail: empEmail,
        legalEntityId: legalEntity.id,
        dateOfJoining: '2026-01-05',
      },
    })
  ).json();
  const roles = (await (await request.get('/api/v1/tenants/roles', { headers })).json()).data;
  await request.post('/api/v1/tenants/invitations', {
    headers,
    data: {
      email: empEmail,
      roleIds: [roles.find((r) => r.systemKey === 'employee').id],
      employeeId: emp.id,
    },
  });

  // HR signs in (two-step) and exports the employee directory.
  await page.goto('/login');
  await page.getByLabel('Work email').fill(owner);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Authentication code').fill(totp(secret, 1));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Reports and exports' }).click();
  await expect(page.getByRole('heading', { name: 'Reports and exports' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Company figures' })).toBeVisible();
  await page.getByLabel('Export', { exact: true }).selectOption('employees');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByText('Export started')).toBeVisible();
  await expect(page.getByText('Ready', { exact: true })).toBeVisible({ timeout: 20_000 }); // built by the worker
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download Employee directory' }).click(),
  ]);
  const csv = await readFile(await download.path(), 'utf8');
  expect(csv).toMatch(new RegExp(`Employee directory · ${company} · exported by Hira HR <${owner}>`));
  expect(csv).toContain('Nila Rao');
  await shot(page, 'reports');
  // The bell shows the export is ready.
  await page.getByRole('link', { name: /Notifications/ }).click();
  await expect(page.getByText('Your export "Employee directory" is ready')).toBeVisible();

  // The employee joins and asks for a copy of their data.
  const ctx = await browser.newContext(VIEW);
  const me = await ctx.newPage();
  await me.goto(linkIn(await waitForEmail(empEmail, /invited to/), '/accept-invite'));
  await me.getByLabel('Your name').fill('Nila Rao');
  await me.getByLabel('Choose a password').fill(PASSWORD);
  await me.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(me.getByText(`You've joined ${company}`)).toBeVisible();
  await me.goto('/login');
  await me.getByLabel('Work email').fill(empEmail);
  await me.getByLabel('Password').fill(PASSWORD);
  await me.getByRole('button', { name: 'Sign in' }).click();
  await me.getByRole('link', { name: 'My privacy' }).click();
  await me.getByLabel('What do you want?').selectOption('PORTABILITY');
  await me.getByRole('button', { name: 'Send request' }).click();
  await expect(me.getByText('Request sent')).toBeVisible();
  await expect(me.getByText(/answer due by .* \(India DPDP Act\)/)).toBeVisible();

  // HR handles it: start, build the file, close.
  await page.getByRole('link', { name: 'Privacy requests' }).click();
  await expect(page.getByText('Response deadlines are provisional')).toBeVisible();
  await page.getByRole('button', { name: /A copy of my data \(file\) · Nila Rao/ }).click();
  await page.getByRole('button', { name: 'Start handling' }).click();
  await expect(page.getByText('Handling started.')).toBeVisible();
  await page.getByRole('button', { name: 'Build their data file' }).click();
  await expect(page.getByText('A data file is ready.')).toBeVisible();
  await page.getByLabel('Note to the person').fill('Your data file is ready to download.');
  await page.getByRole('button', { name: 'Close request' }).click();
  await expect(page.getByText('Request closed. The person has been told.')).toBeVisible();
  await shot(page, 'privacy-handler');

  // The employee is told, and downloads their data.
  await me.getByRole('link', { name: /Notifications/ }).click();
  await expect(me.getByText('Your portability request was fulfilled')).toBeVisible();
  await me.getByRole('link', { name: 'My privacy' }).click();
  await expect(me.getByText('Your data file is ready to download.')).toBeVisible();
  const [mine] = await Promise.all([
    me.waitForEvent('download'),
    me.getByRole('button', { name: 'Download my data' }).click(),
  ]);
  const data = JSON.parse(await readFile(await mine.path(), 'utf8'));
  expect(data.profile).toMatchObject({ firstName: 'Nila', lastName: 'Rao' });
  expect(JSON.stringify(data)).not.toMatch(/"tenantId"|Enc"/);
  await shot(me, 'my-privacy');
  await ctx.close();
});
