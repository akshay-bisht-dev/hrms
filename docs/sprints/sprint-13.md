# Sprint 13 — Recruitment and careers page

Status: **Waiting for approval** · Date: 2026-11-29 · Branch: `sprint-13/recruitment`

## 1. Objectives
- **Hiring pipeline:** requisitions, job postings, candidates, interviews, offers, and turning an accepted offer into an employee.
- **Public careers page** for each company, where candidates apply without an account.
- **Four eyes on spending:** requisitions and offers are approved by someone other than their author.
- **Candidate privacy:** consent, a privacy notice, limited retention and resumes kept in private storage.
- **Exit criterion:** a full hire from careers page to employee record works in a real browser. It does (§8).

## 2. Scope
**In:**
- **Requisitions:**
  - Title, headcount, location, employment type, optional budget range and justification.
  - Flow: draft → submit → approve or send back. Someone with `recruitment.offer.approve` decides, and **never on their own request** (checked in the API and by a database CHECK).
- **Job postings:**
  - Made only from approved requisitions.
  - Each has its own pipeline stages. The first stage is always "Applied" and the last is always "Offer".
  - Draft, published, paused or closed. Only published, public jobs appear on the careers page.
- **Careers page** (`/careers/<company>`):
  - Turned on in Settings → Careers page, with a headline, an introduction and the company's privacy notice for applicants (at least 50 characters).
  - **Applying:**
    - The resume goes straight to private storage through a 5-minute link that is bound to that job.
    - It must be a PDF or Word file up to 5 MB. The worker checks the file's real type and parses it (skills, years of experience). A file that fails the check is deleted and can never be opened.
    - The applicant must accept the privacy notice. Staying in the talent pool is a separate, optional consent.
    - **Bot protection:**
      - a hidden honeypot field;
      - Cloudflare Turnstile CAPTCHA (required in production; the API refuses to start without its keys);
      - rate limits per IP address.
    - **Duplicates:** one candidate per email per company. Applying again to the same job changes nothing and **reveals nothing**: the reply is the same either way.
    - The applicant gets an email confirming the application.
- **Candidates and pipeline:**
  - A board per job, with a column per stage.
  - The candidate page shows the resume (60-second link, only after the check, and every view is logged), parsed skills, stage changes, rejection with a reason, notes, and the full history.
  - **The history is append-only** (database trigger).
  - Recruiters can also add candidates they found elsewhere.
- **Interviews:**
  - Scheduled with a panel of up to 10 people, as video, in person or phone.
  - **Blind feedback:** each panel member sees the others' feedback only after giving their own. Recruiters see all of it.
  - Panel members see only the interviews they are on (My interviews), not the pipeline.
- **Offers:**
  - Drafted at the Offer stage: currency, annual pay (exact decimal, never floating point), joining date, answer-by date.
  - Approved by someone other than the author, then sent.
  - **Sending:**
    - makes a PDF offer letter (its SHA-256 is stored);
    - emails the candidate a personal link. **The email holds no pay details.**
  - The candidate accepts or declines on the link page (`/offer/<token>`). Only a hash of the token is stored. Offers past their date expire overnight.
  - Offers can be withdrawn.
- **Hiring:**
  - An accepted offer becomes an employee record (status preboarding), with the job's department, designation, employment type and work mode.
  - **This needs `employee.profile.create` as well as recruitment access**, so a Recruiter alone cannot create employees (§10).
  - When headcount is reached, the requisition and its jobs close.
- **Retention:**
  - Candidate data is kept **12 months after the last decision**, or **24 months** with talent-pool consent.
  - After that, a nightly job erases the candidate and their resume.
- **Notifications:**
  - requisition submitted (to approvers) and decided (to the author);
  - interview assigned (to panel members);
  - offer submitted (to approvers);
  - offer answered (to the author).
  - People can turn email for these on or off under a new "Hiring" category.
- **Frontend:** recruitment pages (requisitions, jobs, board, candidate, interviews, offers), Careers page settings, and the public careers, job and offer pages.

**Out (later):**
- Calendar invites for interviews.
- Custom scorecards per job (the API stores a scorecard; the screen asks for a recommendation, a rating and notes).
- Careers pages in other languages (Sprint 15).
- Job boards (LinkedIn, Indeed).
- Offer letter templates per company. The letter uses one standard layout.

## 3. Dependencies
- The worker (resume check, nightly expiry and retention), private object storage, and email.
- New production dependencies: `unpdf@1.9.1` (PDF text) and `mammoth@1.13.0` (Word text). `npm audit --omit=dev`: **0 findings**.
- Production needs Cloudflare Turnstile keys (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`).

## 4. Database changes
- **Migration `20261204000000_recruitment`:**
  - **New columns:**
    - requisitions: who decided, when, and the note;
    - candidates: resume file name and check status;
    - applications: source, cover note, stage-changed and decided times;
    - offers: author, approver, decline reason, token hash (unique), letter hash, resulting employee.
  - **CHECKs:**
    - headcount ≥ 1;
    - budget minimum ≤ maximum;
    - a decided application has its time;
    - offer pay > 0;
    - **approver ≠ author**;
    - interview ends after it starts;
    - ratings 1–5.
  - **New tables:** `application_activities` (append-only, trigger in dump-safe `BEGIN…END` form) and `careers_pages`.
- **`db-smoke`: 60/60** on a fresh database.

## 5. API design (40 new operations)
- **`/api/v1/recruitment`** (34 operations):
  - requisitions: list, create, change, submit, decide, status;
  - postings: list, create, read, change, status, board;
  - careers page: read and change;
  - candidates: list, add, read, resume link;
  - applications: stage, reject, notes;
  - interviews: interviewer picker (names only), list, schedule, read, cancel, feedback;
  - offers: list, create, read, submit, decide, send, withdraw, letter link, hire.
- **`/api/v1/public`** (6, no sign-in, rate-limited): careers page, one job, resume upload link, apply, offer by token, answer an offer.
- Everything else needs `recruitment.manage`, except:
  - approving, which needs `recruitment.offer.approve`;
  - hiring, which also needs `employee.profile.create`;
  - interviews, which anyone on the panel can use.

## 6. Backend and worker
- **Recruitment module:** `modules/recruitment/`:
  - `recruitment.service.js`;
  - `careers.service.js` (the public side);
  - `resume-parser.js`;
  - `verify-resume.js`;
  - `offer-letter.js`;
  - routes.
- **Public offer pages:** they work without a company context. The token is looked up by its hash, and the work then runs inside that offer's company.
- **Worker:**
  - The `verify-resume` job checks and parses resumes.
  - `recruitment-daily` runs for every company: offer expiry and candidate retention.
  - New email templates: application received, and offer.

## 7. Frontend
- **New pages:**
  - `pages/recruitment/RecruitmentPages.jsx`: requisitions, jobs, board, candidate, interviews, interview with feedback, offers, Careers page settings.
  - `pages/careers/CareersPages.jsx`: the public careers home, job and apply form, and the offer answer page. They have no app shell and no sign-in.
- **Navigation:**
  - New "Hiring" section. My interviews is shown to everyone; Recruitment only with `recruitment.manage`.
  - Settings → Careers page.
- **Production web image (CSP):**
  - `STORAGE_ORIGINS` replaces `STORAGE_IMG_ORIGIN`. It lists the private storage origins and is now allowed for both images **and uploads** (`connect-src`).
  - Turnstile's script and frame are allowed from `challenges.cloudflare.com`.
  - Checked by building the image: the header is filled in correctly at start.

## 8. Tests (results copied from runs on 2026-11-29)
| Suite | Result |
|---|---|
| Unit: shared 33, payroll 15, backend 136, worker 21, agent 13, frontend 29 | **247 passed** |
| Integration (real MySQL, Redis and S3): recruitment end to end, plus the cross-tenant suite covering every new `:id` route, plus all earlier suites | **233 passed** |
| Database invariants (`db-smoke`, fresh database) | **60/60** |
| End-to-end in a real browser: **hiring from the careers page** (new), plus the 11 earlier journeys | **12 passed** |
| Production web image: CSP header filled from `STORAGE_ORIGINS` | pass |
| Security: `npm audit --omit=dev` 0 findings | pass |
| Lint, format, no-TypeScript, frontend build | pass |

**The new end-to-end journey (5 people, 4 browsers):**
1. A Recruiter raises a requisition. They cannot approve it; HR approves it.
2. The Recruiter publishes the job and turns on the careers page.
3. A candidate applies anonymously with a PDF resume and gets the confirmation email.
4. The resume is checked and parsed by the worker, and its skills appear on the board.
5. The Recruiter moves the candidate to Interview and schedules a panel.
6. The panel member gives blind feedback from My interviews and sees no recruitment pages.
7. The Recruiter drafts the offer; HR approves it; the Recruiter sends it.
8. **The email has no pay in it.** The candidate opens the link, sees the letter and accepts.
9. HR creates the employee; the Recruiter has no button to do so.

**Integration tests cover:**
- approvals refused to the author and to Recruiters;
- stage rules;
- the careers page staying off until turned on;
- resume binding to the job, the honeypot, and dedupe that reveals nothing;
- a fake PDF rejected and deleted;
- panel-only access and blind feedback;
- the offer link (token, single answer, expiry);
- hiring, including the new 403 for Recruiters, and headcount closing the requisition;
- the interviewer picker returning names only;
- retention erasure.

## 9. Screens
![Careers page: applying](sprint-13/careers-apply.png)
![Pipeline board](sprint-13/recruitment-board.png)
![Offers](sprint-13/recruitment-offers.png)
![The candidate's offer page](sprint-13/offer-link.png)

## 10. Review
**Problems found and fixed during the sprint**
1. **Browser uploads were blocked in production (a Sprint 4 bug).** The web image's CSP had `connect-src 'self'`, so uploads straight to storage (employee documents, and now resumes) would have failed in production. They worked in development, where nginx does not serve the app. Fixed with `STORAGE_ORIGINS` (§7), checked against the built image.
2. **A Recruiter could have created employees.** The Recruiter role is described as "hiring pipeline only; no employee records", yet hiring created an employee with recruitment access alone. Hiring now also needs `employee.profile.create`, and a test checks the 403.
3. **Recruiters could not pick an interview panel,** because they cannot read the employee directory. A names-only picker was added.
4. **Moving a candidate to another stage sent the old stage** (found by the E2E test). The page read the dropdown's value after React had reset it.
5. **A requisition approved by someone else did not appear in the job form** until the cached list expired (found by the E2E test). That list is now always fetched fresh.
6. **Two form fields had wrong accessible names** (the resume upload and the panel list). Their labels included hint or option text. Fixed with explicit labels, which also helps screen-reader users.
7. **Cancelling an interview in another company answered 409 instead of 404** (found by the cross-tenant suite).
8. **A Sprint 5 test failed on weekends:** the attendance test expected working-day text on a Sunday. It now accepts the rest-day text.

**Decisions you should know about**
1. **Retention: 12 months after the last decision, 24 with consent.** The applicant privacy notice says so, and each company can reword the notice. **Like the other legal settings, this is provisional until a lawyer reviews it.**
2. **Duplicate applications get the same reply as new ones,** so nobody can use the careers page to find out who has applied.
3. **The offer email carries no pay.** Details are on the personal link page and in the letter.
4. **Production deployments must set `STORAGE_ORIGINS`** (the documents, screenshots and resumes bucket origins) **and the Turnstile keys.** The old `STORAGE_IMG_ORIGIN` setting is replaced.

**Known limits**
- **The Turnstile widget was not loaded in a real browser here,** because this environment cannot reach Cloudflare. The server-side check is covered by tests with a stand-in verifier, and the dev stack runs without a CAPTCHA. Check it once on staging.
- **Resume parsing is heuristic** (skills list, years of experience). It helps people sort applications; it never rejects anyone automatically.
- **Candidate pages and emails are in English only** (Sprint 15).

**Demo steps**
1. Invite someone with the **Recruiter** role.
2. As the Recruiter: Recruitment → Requisitions → new requisition → Submit for approval.
3. As HR: Approve it.
4. As the Recruiter:
   - Jobs → create from the requisition → Publish.
   - Settings → Careers page → turn it on → Save → open the link.
5. Apply in a private window with a PDF resume.
6. As the Recruiter: Jobs → the job → the candidate → move to Interview → schedule with a panel.
7. As the panel member: My interviews → give feedback.
8. As the Recruiter: move the candidate to Offer → draft → submit. As HR: approve. As the Recruiter: send.
9. Open the offer email in Mailpit → the link → Accept.
10. As HR: Offers → Create employee.

## 11. Approval
Waiting for the owner's approval.
