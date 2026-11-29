# Workforce HRMS

Multi-tenant HRMS and remote workforce management SaaS for small and medium companies, worldwide.
**JavaScript only:** React + Vite, Node.js + Express, Prisma + MySQL 8.4, Redis + BullMQ, and later an Electron desktop agent.

- Planning and design: [`docs/`](docs) (Phases 1–5) · Sprint records: [`docs/sprints/`](docs/sprints)
- Status: **Sprint 13 (Recruitment and careers page)** complete, waiting for approval. Sprint records: [`docs/sprints/`](docs/sprints).

## Repository layout

```
apps/
  backend/      Express API (src/), Prisma schema + migrations (prisma/)
  worker/       BullMQ processors and the job scheduler
  frontend/     React 19 + Vite SPA (Tailwind 4, shadcn/ui-style components in JSX)
  agent/        Electron desktop app: work sessions and, only where a company enabled and disclosed it, screenshots
packages/
  shared/       Code shared by all apps: IDs, permission catalog, queue names, validation schemas
  payroll/      Payroll engine (decimal.js, safe formulas) and country packs; statutory rates live in versioned rule data
infrastructure/
  docker/       Dockerfiles, local MySQL init, local S3 config
  nginx/        SPA + API reverse proxy config
  scripts/      Repository checks (no TypeScript, syntax)
docs/           Phase 1–5 deliverables and sprint records
```

## Prerequisites

- Node.js 24 LTS (22.12+ works) and npm 10+
- Docker Desktop (or Docker Engine with Compose v2)
- Git and VS Code (recommended)

## Local setup

Install dependencies (this also generates the Prisma client):

```bash
npm install
```

Create your local environment file:

```bash
cp .env.example .env
```

Generate local signing and encryption secrets into `.env` (never used outside your machine):

```bash
npm run keys:dev -w apps/backend
```

Start MySQL 8.4, Redis 7, S3-compatible storage (SeaweedFS) and Mailpit:

```bash
docker compose up -d
```

Create the local storage buckets (SeaweedFS stands in for S3):

```bash
npm run storage:init -w apps/backend
```

Apply database migrations:

```bash
npm run db:migrate
```

Seed reference data (currencies, countries, permission catalog, plans). Safe to run repeatedly:

```bash
npm run db:seed
```

Start the API on http://localhost:3000 (Swagger UI at http://localhost:3000/api/docs):

```bash
npm run dev:backend
```

Start the background worker in a second terminal:

```bash
npm run dev:worker
```

Register the repeatable jobs (run once, or again after adding schedules). They include the work-session sweeper (every minute: marks silent sessions disconnected and closes abandoned ones at their last heartbeat), the attendance roll-up (every 30 minutes), applying future-dated job changes (hourly) and leave accruals with year-end carry-forward (every 6 hours):

```bash
npm run scheduler -w apps/worker
```

Start the frontend on http://localhost:5173 in a third terminal:

```bash
npm run dev:frontend
```

The desktop app is described under [Desktop app](#desktop-app-development).

### Local URLs

| Service                  | URL                                                        |
| ------------------------ | ---------------------------------------------------------- |
| Frontend                 | http://localhost:5173                                      |
| API                      | http://localhost:3000                                      |
| Swagger UI               | http://localhost:3000/api/docs                             |
| MySQL                    | localhost:3306 (user `hrms`, password `hrms_dev_password`) |
| Redis                    | localhost:6379                                             |
| S3-compatible storage    | http://localhost:9000                                      |
| Mailpit (captured email) | http://localhost:8025                                      |

## Tests and checks

Unit tests (no services needed):

```bash
npm test
```

Integration tests run against a disposable database (`hrms_test`, created by the local MySQL init script) and Redis. Migrate it once:

```bash
DATABASE_URL='mysql://hrms:hrms_dev_password@127.0.0.1:3306/hrms_test?allowPublicKeyRetrieval=true' npm run db:migrate
```

Then run the database invariant checks and the integration tests:

```bash
DATABASE_URL='mysql://hrms:hrms_dev_password@127.0.0.1:3306/hrms_test?allowPublicKeyRetrieval=true' npm run db:check -w apps/backend
```

```bash
DATABASE_URL='mysql://hrms:hrms_dev_password@127.0.0.1:3306/hrms_test?allowPublicKeyRetrieval=true' npm run test:integration
```

End-to-end tests in a real browser (needs the API, worker and frontend running, plus Mailpit from Docker Compose). All journeys run in parallel from one IP address, so start the API with a higher per-IP sign-in limit for the run (the production default stays 60 a minute):

```bash
AUTH_IP_LIMIT_PER_MIN=300 npm run dev:backend
```

Then:

```bash
npm run test:e2e
```

The monitoring journey also drives the real desktop app, so it needs a display. On a headless Linux machine run the suite under Xvfb, with `xdotool` installed (the app uses it to see which application is in front; without it, every capture is skipped by design):

```bash
xvfb-run -a npm run test:e2e
```

Without a display, that one journey is skipped and the others run.

Repository checks, lint and formatting:

```bash
npm run check:no-ts && npm run check:syntax && npm run lint && npm run format:check
```

Production build of the frontend:

```bash
npm run build
```

## Desktop app (development)

The desktop app talks to the API at `HRMS_API_URL` (default `http://localhost:3000`; any other address must be HTTPS). Start it with:

```bash
HRMS_API_URL=http://localhost:3000 npm start -w apps/agent
```

In the web app, open **My work → Connect the desktop app** and enter the code in the app. Screenshots are taken only when the company completed **Settings → Monitoring**, the person's country allows it, the notice period has passed, the person read the notice, an administrator approved the computer, and a work session is running. Installers are built by `npm run dist -w apps/agent` (see [Desktop releases](#desktop-releases)).

On Linux the app needs `xdotool` (X11). Wayland is not supported for screenshots.

## Desktop releases

Pushing a tag `agent-vX.Y.Z` (matching `apps/agent/package.json`) runs `.github/workflows/desktop-release.yml`: tests, then macOS, Windows and Linux builds, a fuse check, checksums, and a **draft** GitHub release that a person reviews and publishes. Locally, an unpacked build for your platform:

```bash
npm run dist:dir -w apps/agent
```

- **Signing is driven by repository secrets only** (`MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_API_KEY_P8_BASE64`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `WIN_CERT_PFX_BASE64`, `WIN_CERT_PASSWORD`, `WIN_PUBLISHER_NAME`). Without them, builds are named `…-unsigned`, never auto-update, and the release notes say so.
- Electron fuses are set at package time (no RunAsNode, no `NODE_OPTIONS` or inspect flags, app only from an integrity-checked archive).
- Apps older than `AGENT_MIN_VERSION` are refused screenshots by the server and told to update.

## Billing and the Super Admin console

- Companies manage their plan at **Settings → Billing** (needs `subscription.manage`). Payment happens on Stripe's hosted pages. Locally, leave `STRIPE_SECRET_KEY` empty and the page says online payment is not set up.
- Stripe sends webhooks to `POST /api/v1/billing/webhooks/stripe`. Set `STRIPE_WEBHOOK_SECRET` to that endpoint's signing secret. For local testing: `stripe listen --forward-to localhost:3000/api/v1/billing/webhooks/stripe`.
- The **Super Admin console** is at `/platform`. It has its own sign-in (password and a two-step code every time, 15 minutes, nothing stored in the browser). It shows billing and usage only, never company data. Access is granted only from the command line, to a person with a verified account and two-step verification:

```bash
npm run platform:admin -w apps/backend -- grant someone@example.com OWNER
```

Roles: `OWNER` (everything), `SUPPORT` (companies, trials), `BILLING` (suspend, reactivate, prices, payment events), `SECURITY` (audit log). `list` and `revoke <email>` are also available.

## Load testing

k6 runs from its Docker image; the seed creates companies, employees and running work sessions through the real API (needs the API, worker and Mailpit):

```bash
COMPANIES=4 EMPLOYEES=50 node tests/load/seed.mjs
```

Start the API without `--watch` and with a higher sign-in limit (several instances emulate tasks behind the load balancer), then:

```bash
docker run --rm --network host -e API_URLS=http://localhost:3000,http://localhost:3001,http://localhost:3002 -v "$PWD/tests/load:/load" grafana/k6:1.3.0 run /load/hrms.k6.js
```

Thresholds are the Phase 1 targets (p95 reads < 300 ms, writes < 500 ms, 250 heartbeats/s); k6 exits non-zero if any is missed.

## Backup and restore drill

See [`docs/runbooks/backup-restore.md`](docs/runbooks/backup-restore.md). Locally (after the load-test seed, with `mysqlbinlog` installed):

```bash
npm run drill:restore
```

## Recruitment and careers page

- Recruiters work under **Recruitment** (needs `recruitment.manage`). Requisitions and offers are approved by someone else with `recruitment.offer.approve`. Turning an accepted offer into an employee also needs `employee.profile.create`.
- Each company's public careers page is at `/careers/<company-slug>`. Turn it on in **Settings → Careers page**. Candidates answer offers at `/offer/<token>`, from the link in their email.
- Applying is protected by a honeypot, per-IP rate limits and Cloudflare Turnstile. Locally, leave the `TURNSTILE_*` keys empty and no CAPTCHA is shown. Production refuses to start without them.

## Production-like stack in Docker

Builds the API, worker and web images, runs migrations and the seed in a one-off container, then serves the SPA and API through Nginx on http://localhost:8080:

```bash
docker compose --profile app up -d --build
```

The web image fills its Content-Security-Policy at start from `STORAGE_ORIGINS`: the space-separated origins of the private buckets (documents, screenshots, resumes). Browsers may upload to them and show images from them, and nothing else. **Set it in every deployment**, or uploads from the browser are blocked.

Behind a TLS-inspecting corporate proxy, pass your proxy's CA certificate as an optional build secret (it is never stored in an image layer):

```bash
docker build --secret id=extra_ca,src=/path/to/proxy-ca.pem -f infrastructure/docker/backend.Dockerfile -t hrms-backend:dev .
```

## Troubleshooting

| Symptom                                                          | Cause and fix                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Invalid environment configuration: DATABASE_URL …` at startup   | `.env` missing or incomplete. Run `cp .env.example .env`. `npm start` deliberately ignores `.env`; use the `dev` scripts locally.                                                                                                                            |
| Migration fails with database error **1419**                     | MySQL has binary logging on, and the app user can't create triggers without `log_bin_trust_function_creators=1`. The compose file sets it. For other servers, run `SET GLOBAL log_bin_trust_function_creators = 1;` as root, or use the RDS parameter group. |
| `P3018 A migration failed to apply` after a failed run           | Local only: `docker compose down -v` removes the database volume, then migrate again. Never do this in production; use `prisma migrate resolve`.                                                                                                             |
| `/health/ready` returns 503                                      | The body says which dependency is down. Check `docker compose ps`.                                                                                                                                                                                           |
| Port 3306/6379/5173 already in use                               | Stop the other service, or change the published port in `docker-compose.yml` and the matching URL in `.env`.                                                                                                                                                 |
| Frontend shows "Couldn't reach the API"                          | Start the API (`npm run dev:backend`). Vite proxies `/api` and `/health` to port 3000.                                                                                                                                                                       |
| `SELF_SIGNED_CERT_IN_CHAIN` during `docker build`                | A TLS-inspecting proxy. Pass its CA as `--secret id=extra_ca,src=…` (see above).                                                                                                                                                                             |
| `Invalid environment configuration: JWT_ACCESS_PRIVATE_KEY …`    | Run `npm run keys:dev -w apps/backend` once.                                                                                                                                                                                                                 |
| E2E or manual sign-ins get "Too many attempts"                   | Per-IP and per-account limits work as designed. Locally, `docker compose exec redis redis-cli --scan --pattern 'rl:*' \| xargs docker compose exec -T redis redis-cli del`, or wait for the window to pass. `npm run test:e2e` clears them itself.           |
| Past days show "Not recorded" in Team attendance                 | Day rows for people who didn't clock in are created by the roll-up job. Start the worker and run `npm run scheduler -w apps/worker` once. After changing shifts or rules, use Settings → Attendance → Recalculate.                                           |
| A work session never shows "Disconnected" or never closes        | The sweeper runs in the worker. Start it and run `npm run scheduler -w apps/worker` once. The page sends a signal only while a work session runs.                                                                                                            |
| Desktop app shows "last skipped: could not check"                | It can't tell which application is in front, so it skips the screenshot rather than risk capturing an excluded app. On Linux install `xdotool`; on macOS allow Accessibility for the app.                                                                    |
| Desktop app: "Running as root without --no-sandbox"              | Only in containers running as root: start it with `--no-sandbox` and `HRMS_AGENT_CI_NO_OS_SANDBOX=1` (development builds only; packaged builds always use the OS sandbox).                                                                                   |
| "Online payment is not set up yet" on Settings → Billing         | `STRIPE_SECRET_KEY` is empty (expected locally). Webhooks also need `STRIPE_WEBHOOK_SECRET`.                                                                                                                                                                 |
| Every change answers "subscription_required" (402)               | The company is suspended or cancelled: pay in Settings → Billing, or reactivate it in the Super Admin console. Reading, export and billing still work.                                                                                                       |
| Clock-in says "Your sign-in is not linked to an employee record" | Link the account in Settings → Members, or invite the person from their employee profile (_Invite to sign in_).                                                                                                                                              |
| Jest says "did not exit one second after the test run"           | A test left a Redis or DB connection open. BullMQ does not close connections it is given; close them in `afterAll`.                                                                                                                                          |
