# Sprint 11 — Billing, Super Admin and desktop releases

Status: **Approved** · Date: 2026-11-28 · Branch: `sprint-11/release-billing`

## 1. Objectives
- Companies can pay for the product: per-employee plans, Stripe checkout and customer portal, invoices and usage.
- A clear lifecycle: trial → active → payment overdue → suspended / cancelled. Its effects are enforced on the server.
- Platform operators get a Super Admin console that never shows company data.
- The desktop app can be packaged, hardened, signed when certificates exist, and updated.
- **Exit criterion:** webhook idempotency tests (met; see §9).

## 2. Scope
**In:**
- **Plans and prices:**
  - Per-employee prices in several currencies, monthly or yearly.
  - Amounts are DECIMAL(19,4) strings everywhere; conversion to the provider's minor units uses decimal.js and each currency's ISO 4217 minor units (JPY 0, KWD 3…). No floating point.
- **Stripe (gateway interface; another provider can be added):**
  - Hosted Checkout and the hosted customer portal, so **card data never touches our servers**.
  - Customer creation with an idempotency key per company.
  - Seat sync when the employee count changes.
- **Webhooks:**
  - Verified against the **raw request body** with the endpoint secret; Stripe's verifier also enforces a 5-minute timestamp tolerance against old replays.
  - **Idempotent:** each provider event is stored once (unique provider + event id), a Redis lock stops two deliveries of the same event racing, and an event already applied answers 200 without changing anything.
  - **Out of order:** a subscription update older than the last one applied is ignored.
  - An event for a subscription we don't know yet answers 409 so Stripe retries later.
  - A subscription can only attach to the company named in its own metadata **and** owning that Stripe customer (an event with a forged customer id is ignored).
  - Handled: checkout completed, subscription created/updated/deleted, invoice paid / payment failed / finalized.
- **Lifecycle and its effects:**
  - Payment failure → **payment overdue** (works normally, with a warning) → after `BILLING_GRACE_DAYS` (default 14) → **suspended**.
  - A trial that ends without a subscription → suspended. Subscription ended → cancelled.
  - Suspended and cancelled companies **can sign in, read, export and pay, but every change answers 402 `subscription_required`**. The desktop app and background jobs stop for them.
  - Paying brings the company back at once (status cache cleared).
- **Usage metering:** a daily job per company records active employees, monitored employees and screenshot storage, syncs seats, and runs the sweep above.
- **Plan limits:** adding an employee beyond the plan's maximum is refused; screen monitoring needs a plan that includes it.
- **Super Admin console (`/platform`):**
  - **Separate sign-in:** password **and** a two-step code every time; account lockout as for normal sign-in; codes can't be reused.
  - **Its own token:** audience `platform`, 15 minutes, no refresh, in memory only. It works only on `/platform` routes, and company tokens don't work there.
  - Removing an operator ends their token at once.
  - **Roles:**
    - OWNER: everything.
    - SUPPORT: companies and trials.
    - BILLING: suspend, reactivate, prices and payment events.
    - SECURITY: audit log.
  - **Companies:** list with counts by status, and a detail view with plan, members count, subscriptions, invoices, usage, and platform and billing history. **No company data** (people, pay, screenshots): the platform context has no company, so the company-scoped database client can't read any.
  - **Actions:** suspend, reactivate (active if paid, otherwise a new trial) and extend a trial, each with a reason. Plans and prices, payment events not yet applied, and the platform audit log.
  - **Granting access:** only by a command-line tool on a trusted machine (`npm run platform:admin`), to a verified account with two-step verification. There is no API for it.
  - Every action is audited once, as `PLATFORM_ADMIN`, with the operator and reason.
- **Company billing page (`/settings/billing`):** status, plan, seats, renewal, invoices, usage, plan choice, and the portal. App-wide banner for payment overdue, suspended, cancelled, and trials ending within 7 days.
- **Desktop releases:**
  - electron-builder for macOS (dmg and zip, arm64 and x64), Windows (NSIS, x64 and arm64) and Linux (AppImage and deb).
  - **Electron fuses:** no RunAsNode, no `NODE_OPTIONS`, no inspect flags, app only from an integrity-checked asar, no extra file:// privileges, cookie encryption.
  - The window now loads from a private `app://` scheme that can read only the renderer folder (file:// pages lose their privileges with the fuse).
  - **macOS entitlements:** JIT only. No camera, microphone, location, contacts or Apple Events.
  - **Signing and notarization run only when secrets exist.** Otherwise builds are named `…-unsigned`, auto-update is off in them, and the draft release says so.
  - **Release workflow** on `agent-v*` tags: tests, tag/version check, three-platform build, fuse check, signing material removed, SHA-256 checksums, **draft** release that a person publishes.
  - **Auto-update** (electron-updater, GitHub releases) only in packaged, signed builds; updates install on quit.
  - **Minimum version:**
    - A public endpoint returns the latest and minimum versions and the download link.
    - The app sends its version on every call.
    - **The server refuses screenshots from apps older than the minimum**: `agent/me` says `UPDATE_REQUIRED`, and slots answer 403. Work sessions still work.
- **Production CSP:** the web image fills `img-src` with `STORAGE_IMG_ORIGIN` at start, so 60-second signed screenshot links can display (the item left open in Sprint 10).

**Out:**
- **Break-glass access to company data** for support (the table exists; the approval flow is a later sprint).
- Tax handling beyond what Stripe returns on invoices; coupons; plan changes mid-period from our UI (the Stripe portal handles them).
- Real certificates (your decision: "Not yet"). The pipeline is ready for them.

## 3. Dependencies
- Stripe account: secret key and webhook signing secret (production). Without them, checkout and the portal answer "not set up yet".
- For signed installers: an Apple Developer ID certificate and App Store Connect API key, and a Windows code-signing certificate, as repository secrets.

## 4. Database changes
- **Migration `20261202000000_billing`:**
  - Companies: payment overdue since, status reason, provider customer id (unique).
  - Subscriptions: time of the newest provider update; unique provider subscription id.
  - CHECK constraints: seats ≥ 1, period end ≥ start, invoice amounts ≥ 0, price ≥ 0, and a company that is payment overdue must say since when.
- **`db-smoke`:** **52/52** on a fresh database (7 new: the CHECKs above, provider subscription uniqueness, and webhook event uniqueness, the database half of idempotency).

## 5. API design (19 new operations)
**`/api/v1/billing`**
- `/plans` (public).
- `/` (overview).
- `/checkout` and `/portal` (`subscription.manage`).
- `/webhooks/stripe` (public, raw body, signature required).

**`/api/v1/platform`** (platform token)
- `/auth/login`, `/me`.
- `/tenants`, `/tenants/{id}`, and `/suspend`, `/reactivate`, `/extend-trial`.
- `/plans` (list, create, change), `/plans/{id}/prices`.
- `/webhook-events`, `/audit`.

**`/api/v1/devices/agent/latest-version`** (public).

## 6. Backend implementation
- **`modules/billing/`:**
  - `lifecycle.js`: pure rules, unit-tested.
  - `gateway.js`: Stripe behind an interface, plus minor-unit conversion.
  - `billing.service.js`: overview, checkout, portal, webhook handling, daily job, seats and plan checks, status changes.
  - `billing.routes.js`.
- The access middleware caches each company's status in Redis for 30 seconds and answers 402 for changes while suspended or cancelled; billing and sign-in stay open.
- **`modules/platform/`:** the `platformAccess()` guard, the service and the routes. The auth service gained `platformLogin`.
- **Worker:** `billing-daily` fans out one job per company.
- `scripts/platform-admin.mjs`: grant, revoke, list (audited).

## 7. Frontend implementation
- `pages/settings/BillingPage.jsx`, and the billing banner in the app shell.
- `pages/platform/PlatformPages.jsx`: the console, outside the company app shell, with its own in-memory token (`services/platform.js`).
- Money is formatted from decimal strings by `Intl.NumberFormat` (never parsed to floats).

## 8. Desktop app
- `electron-builder.config.cjs`, `build/entitlements.mac.plist`.
- `src/main/updates.js`: auto-update, signed builds only.
- `src/main/core/version.js`, and the `X-Agent-Version` header.
- `.github/workflows/desktop-release.yml`.
- **Verified here:** a packaged Linux build starts as a normal user, renders its window (screenshot below), and its fuses read back exactly as configured. macOS and Windows builds run on the release workflow's runners.

## 9. Tests (results copied from runs on 2026-11-28)
| Suite | Result |
|---|---|
| Unit: shared 30, payroll 15, backend 130, worker 18 (billing fan-out), agent 13 (versions, version header), frontend 29 | **235 passed** |
| Integration (real MySQL, Redis and S3): **billing 13**, **platform 7**, monitoring 21 (minimum version), cross-tenant suite, and all earlier suites | **204 passed** |
| Database invariants (`db-smoke`, fresh database) | **52/52** |
| End-to-end in a real browser: **billing page and Super Admin console** (new), plus the 9 earlier journeys including the real desktop app | **10 passed** |
| Packaged desktop app (Linux): build, fuse read-back, launch and render | pass |
| Web image: CSP contains the storage origin when set, and nothing extra when not | pass |
| Lint, format, no-TypeScript, frontend build | pass |

**Webhook idempotency and safety (exit criterion), billing integration tests:**
- Unsigned, wrongly signed and tampered events are refused, and nothing is stored. (Stale timestamps are rejected by Stripe's verifier, with a 5-minute tolerance; there is no separate test of our own for them.)
- The same event delivered twice is applied once.
- **Three concurrent deliveries** of one event are applied once; the overlapping ones get 409 and become duplicates on retry.
- An older subscription update arriving after a newer one is ignored.
- An event for a customer that isn't the company's own is ignored (not applied).
- An unknown subscription answers 409 (Stripe retries).
- Payment failure → overdue; paid → active; past grace → suspended.
- A suspended company reads (200), is refused changes (402), can still sign in fresh, and is writable again the moment an invoice is paid.
- An ended trial is suspended; a deleted subscription cancels.
- Plan employee limit and monitoring add-on enforced.

**Platform isolation, platform integration tests:**
- Sign-in needs an operator, the password and an unused code; an operator without two-step verification is refused.
- Company tokens fail on `/platform`, and platform tokens fail on company routes.
- Removing an operator ends their token at once.
- Company detail contains no company data.
- Role checks: SUPPORT can't suspend or create plans; audit and payment events need their roles.
- Suspend → 402 for the company → reactivate → writable, audited **once** with the operator and reason.
- Prices are decimal strings; a float is refused; an unknown currency is refused.

**End-to-end:**
1. The owner opens Billing: free trial, per-employee prices, payment not set up locally.
2. An operator, granted by the command-line tool, signs in to `/platform` with password and code, finds the company and suspends it with a reason.
3. The company sees the suspension banner and can still read.
4. The operator reactivates; the company sees "Your free trial ends on…".
5. Both actions are in the audit log; signing out forgets the token.

## 10. Documentation
- README: desktop releases, billing and the Super Admin console, troubleshooting.
- `.env.example`: Stripe, grace days, agent versions.
- Swagger, and this record.
- Screenshots in `docs/sprints/sprint-11/`.

## 11. Review
**Decisions you should know about**
1. **Installers are unsigned until you add certificates** (your choice). Unsigned builds are clearly named, never auto-update, and their draft release warns users. Adding the secrets listed in the README turns signing and notarization on with no code change.
2. **Releases are drafts.** The update feed serves only releases a person has published.
3. **Platform access can't be granted through the app.** Only the command-line tool on a trusted machine can, and only to someone with two-step verification.

**Problems found and fixed during the sprint**
1. **Two copies of the same webhook arriving together were both applied.** Fixed with a per-event Redis lock on top of the unique event row (caught by the concurrency test).
2. **Suspended and cancelled companies couldn't sign in at all**, so they couldn't pay or export, which is the opposite of the lifecycle's promise. Sign-in, the company switcher and switching now accept them; changes are still refused (caught while building the banner; now tested).
3. **Console status changes were audited twice** (once by billing, once by the console). Now once, attributed to the operator with their reason (caught by the E2E test).
4. **The packaged app couldn't load its image library.** sharp's native files must sit outside the archive; they are now unpacked (caught by launching the packaged build).
5. **The packaged app's window was blank**, because the fuse that removes file:// privileges stops it loading its own page. It now uses a private `app://` scheme limited to the renderer folder (caught the same way).
6. **Integration-test plans were public** and appeared on every company's billing page in the shared development database. They are now private, and the leftovers were hidden (caught from the documentation screenshot).

**Deviations**
| Plan | Now | Reason |
|---|---|---|
| Signed and notarized installers | Pipeline ready; builds unsigned | No certificates yet (your decision) |
| Auto-update for all builds | Signed builds only | An unsigned app can't prove an update is genuine |
| Break-glass support access | Later sprint | Needs its own approval flow and tests |

**Known limits**
- **`npm audit`:** production dependencies have **0** advisories. Development-only advisories went from 18 to **23 moderate** (electron-builder's `glob`/`minimatch`, used at build time only); **none high**.
- Payment events are retried by Stripe; the console lists those not applied yet, but can't replay them by hand.
- Invoice PDFs are in the Stripe portal; we store the numbers and amounts.

**Demo steps**
1. Grant yourself the console: `npm run platform:admin -w apps/backend -- grant you@example.com OWNER` (your account needs two-step verification).
2. As a company owner: Settings → Billing.
3. Open `/platform`, sign in with password and code, then Companies → choose one → Suspend with a reason.
4. Back in the company: the banner appears; changes are refused; billing still opens. Reactivate from the console.
5. Desktop: `npm run dist:dir -w apps/agent`, then run the app from `apps/agent/dist/`.

![Billing page](sprint-11/billing-page.png)
![Super Admin console](sprint-11/platform-console.png)
![Packaged desktop app (Linux, unsigned)](sprint-11/agent-packaged-linux.png)

## 12. Approval
Approved by the owner on 2026-11-28; merged to `main` through a pull request after CI passed. Installers stay unsigned until certificates are added as repository secrets.
