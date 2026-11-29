import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useParams } from 'react-router';
import { recruitmentApi as api } from '@/services/recruitment';
import { openSignedUrl } from '@/services/employees';
import { orgApi } from '@/services/org';
import { money } from '@/services/billing';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { useAuth } from '@/context/AuthContext';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, SelectField } from '@/components/ui/field';
import { cn } from '@/utils/cn';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';
const TONE = {
  DRAFT: 'neutral',
  PENDING_APPROVAL: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  ON_HOLD: 'neutral',
  CLOSED: 'neutral',
  PUBLISHED: 'success',
  PAUSED: 'warning',
  SENT: 'info',
  ACCEPTED: 'success',
  DECLINED: 'danger',
  EXPIRED: 'neutral',
  WITHDRAWN: 'neutral',
  SCHEDULED: 'info',
  COMPLETED: 'success',
  CANCELLED: 'neutral',
};
const useRefresh = () => {
  const qc = useQueryClient();
  return (msg) => () => {
    qc.invalidateQueries({ queryKey: ['recruitment'] });
    return msg ?? null;
  };
};
const Status = ({ s }) => {
  const { t } = useTranslation();
  return <Badge tone={TONE[s] ?? 'neutral'}>{t(`recruitment.status.${s}`, s)}</Badge>;
};
const when = (d, lang) =>
  d ? new Date(d).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

/** Section navigation shared by the recruiter pages. */
function Tabs() {
  const { t } = useTranslation();
  const { can } = useAuth();
  const tabs = can('recruitment.manage') ? ['requisitions', 'jobs', 'interviews', 'offers'] : ['interviews'];
  const tab = ({ isActive }) =>
    cn(
      'rounded-[var(--radius-control)] border px-3 py-1.5 text-sm',
      isActive ? 'border-primary bg-primary-soft font-semibold' : 'border-border',
    );
  return (
    <nav aria-label={t('recruitment.sections')} className="flex flex-wrap gap-2">
      {tabs.map((k) => (
        <NavLink key={k} to={`/recruitment/${k}`} className={tab}>
          {t(`recruitment.tabs.${k}`)}
        </NavLink>
      ))}
    </nav>
  );
}
function Header({ title, subtitle }) {
  return (
    <header className="flex flex-col gap-3">
      <h1 className="text-3xl font-bold">{title}</h1>
      {subtitle && <p className="text-sm text-text-muted">{subtitle}</p>}
      <Tabs />
    </header>
  );
}

// ── Requisitions ──
export function RequisitionsPage() {
  const { t } = useTranslation();
  const { can } = useAuth();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recruitment', 'requisitions'], queryFn: api.requisitions });
  const [f, setF] = useState({ title: '', headcount: '1', location: '', justification: '' });
  const create = useFormAction(
    () =>
      api.createRequisition({
        title: f.title,
        headcount: Number(f.headcount),
        ...(f.location ? { location: f.location } : {}),
        ...(f.justification ? { justification: f.justification } : {}),
      }),
    refresh(t('recruitment.reqCreated')),
  );
  const act = useFormAction(({ fn }) => fn(), refresh());
  return (
    <div className="flex flex-col gap-6">
      <Header title={t('recruitment.tabs.requisitions')} subtitle={t('recruitment.reqSubtitle')} />
      {can('recruitment.manage') && (
        <form
          className={`${card} flex flex-col gap-3 p-5`}
          onSubmit={(e) => {
            e.preventDefault();
            create.run();
          }}
        >
          <h2 className="text-lg font-semibold">{t('recruitment.newReq')}</h2>
          <FormMessages action={create} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label={t('recruitment.role')}
              required
              value={f.title}
              onChange={(e) => setF({ ...f, title: e.target.value })}
              error={create.errors.title}
            />
            <Field
              label={t('recruitment.headcount')}
              type="number"
              min="1"
              value={f.headcount}
              onChange={(e) => setF({ ...f, headcount: e.target.value })}
            />
            <Field
              label={t('recruitment.location')}
              value={f.location}
              onChange={(e) => setF({ ...f, location: e.target.value })}
            />
          </div>
          <Field
            label={t('recruitment.justification')}
            value={f.justification}
            onChange={(e) => setF({ ...f, justification: e.target.value })}
          />
          <div>
            <Button type="submit" disabled={create.pending}>
              {t('recruitment.saveDraft')}
            </Button>
          </div>
        </form>
      )}
      <FormMessages action={act} />
      <section className={card} aria-label={t('recruitment.tabs.requisitions')}>
        {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
        <ul className="divide-y divide-slate-100">
          {(q.data?.data ?? []).map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
              <span>
                <span className="font-medium">{r.title}</span>
                <span className="text-text-muted"> · {t('recruitment.people', { count: r.headcount })}</span>
                {r.decisionNote && <span className="text-text-muted"> · {r.decisionNote}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <Status s={r.status} />
                {['DRAFT', 'REJECTED'].includes(r.status) && r.mine && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => act.run({ fn: () => api.submitRequisition(r.id) })}
                  >
                    {t('recruitment.submit')}
                  </Button>
                )}
                {r.status === 'PENDING_APPROVAL' && !r.mine && can('recruitment.offer.approve') && (
                  <>
                    <Button
                      size="sm"
                      onClick={() =>
                        act.run({ fn: () => api.decideRequisition(r.id, { decision: 'APPROVED' }) })
                      }
                    >
                      {t('recruitment.approve')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        act.run({ fn: () => api.decideRequisition(r.id, { decision: 'REJECTED' }) })
                      }
                    >
                      {t('recruitment.reject')}
                    </Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ── Jobs ──
export function JobsPage() {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const jobs = useQuery({ queryKey: ['recruitment', 'postings'], queryFn: api.postings });
  // Approvals come from someone else, so always fetch the latest list here.
  const reqs = useQuery({
    queryKey: ['recruitment', 'requisitions'],
    queryFn: api.requisitions,
    refetchOnMount: 'always',
  });
  const approved = (reqs.data?.data ?? []).filter((r) => r.status === 'APPROVED');
  const [f, setF] = useState({
    requisitionId: '',
    title: '',
    description: '',
    stages: 'Applied, Screening, Interview, Offer',
  });
  const create = useFormAction(
    () =>
      api.createPosting({
        requisitionId: f.requisitionId,
        title: f.title,
        description: f.description,
        pipelineStages: f.stages
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    refresh(t('recruitment.jobCreated')),
  );
  const act = useFormAction(({ id, status }) => api.postingStatus(id, status), refresh());
  return (
    <div className="flex flex-col gap-6">
      <Header title={t('recruitment.tabs.jobs')} subtitle={t('recruitment.jobsSubtitle')} />
      <p className="text-sm">
        <Link className="underline" to="/settings/careers">
          {t('recruitment.careersLink')}
        </Link>
      </p>
      <form
        className={`${card} flex flex-col gap-3 p-5`}
        onSubmit={(e) => {
          e.preventDefault();
          create.run();
        }}
      >
        <h2 className="text-lg font-semibold">{t('recruitment.newJob')}</h2>
        <FormMessages action={create} />
        <SelectField
          label={t('recruitment.fromReq')}
          required
          value={f.requisitionId}
          onChange={(e) =>
            setF({
              ...f,
              requisitionId: e.target.value,
              title: f.title || approved.find((r) => r.id === e.target.value)?.title || '',
            })
          }
        >
          <option value="">—</option>
          {approved.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </SelectField>
        <Field
          label={t('recruitment.jobTitle')}
          required
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          error={create.errors.title}
        />
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t('recruitment.description')}
          <textarea
            className="min-h-28 rounded-[var(--radius-control)] border border-border p-2 font-normal"
            required
            value={f.description}
            onChange={(e) => setF({ ...f, description: e.target.value })}
          />
          {create.errors.description && (
            <span className="text-xs text-red-700">{create.errors.description}</span>
          )}
        </label>
        <Field
          label={t('recruitment.stages')}
          hint={t('recruitment.stagesHint')}
          value={f.stages}
          onChange={(e) => setF({ ...f, stages: e.target.value })}
          error={create.errors.pipelineStages}
        />
        <div>
          <Button type="submit" disabled={create.pending || !f.requisitionId}>
            {t('recruitment.createJob')}
          </Button>
        </div>
      </form>
      <FormMessages action={act} />
      <section className={card} aria-label={t('recruitment.tabs.jobs')}>
        <ul className="divide-y divide-slate-100">
          {(jobs.data?.data ?? []).map((j) => (
            <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
              <span>
                <Link to={`/recruitment/jobs/${j.id}`} className="font-medium underline">
                  {j.title}
                </Link>
                <span className="text-text-muted">
                  {' '}
                  · {t('recruitment.activeApps', { count: j.counts.ACTIVE ?? 0 })}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <Status s={j.status} />
                {['DRAFT', 'PAUSED'].includes(j.status) && (
                  <Button size="sm" onClick={() => act.run({ id: j.id, status: 'PUBLISHED' })}>
                    {t('recruitment.publish')}
                  </Button>
                )}
                {j.status === 'PUBLISHED' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => act.run({ id: j.id, status: 'PAUSED' })}
                  >
                    {t('recruitment.pause')}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/** The pipeline of one job: a column per stage. */
export function BoardPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recruitment', 'board', id], queryFn: () => api.board(id) });
  const [f, setF] = useState({ firstName: '', email: '' });
  const add = useFormAction(
    () => api.addCandidate({ postingId: id, firstName: f.firstName, email: f.email }),
    refresh(t('recruitment.candidateAdded')),
  );
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  if (!q.data) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  return (
    <div className="flex flex-col gap-6">
      <Header title={q.data.posting.title} subtitle={t('recruitment.boardSubtitle')} />
      <div className="flex gap-3 overflow-x-auto pb-2">
        {q.data.stages.map((s) => (
          <section
            key={s.name}
            aria-label={s.name}
            className={`${card} flex min-w-56 flex-1 flex-col gap-2 p-3`}
          >
            <h2 className="text-sm font-semibold">
              {s.name} <span className="text-text-muted">({s.applications.length})</span>
            </h2>
            {s.applications.map((a) => (
              <Link
                key={a.id}
                to={`/recruitment/candidates/${a.candidateId}`}
                className="rounded-[var(--radius-control)] border border-border p-2 text-sm hover:bg-bg"
              >
                <span className="font-medium">{a.name}</span>
                {a.skills.length > 0 && (
                  <span className="block text-xs text-text-muted">{a.skills.join(', ')}</span>
                )}
              </Link>
            ))}
          </section>
        ))}
      </div>
      <form
        className={`${card} flex flex-wrap items-end gap-3 p-4`}
        onSubmit={(e) => {
          e.preventDefault();
          add.run();
        }}
      >
        <FormMessages action={add} />
        <Field
          label={t('careers.firstName')}
          required
          value={f.firstName}
          onChange={(e) => setF({ ...f, firstName: e.target.value })}
        />
        <Field
          label={t('careers.email')}
          type="email"
          required
          value={f.email}
          onChange={(e) => setF({ ...f, email: e.target.value })}
          error={add.errors.email}
        />
        <Button type="submit" variant="secondary" disabled={add.pending}>
          {t('recruitment.addCandidate')}
        </Button>
      </form>
    </div>
  );
}

// ── Candidate ──
export function CandidatePage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recruitment', 'candidate', id], queryFn: () => api.candidate(id) });
  const resume = useFormAction(async () => openSignedUrl((await api.resumeUrl(id)).url));
  const act = useFormAction(({ fn }) => fn(), refresh());
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  if (!q.data) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  const c = q.data;
  return (
    <div className="flex flex-col gap-6">
      <Header
        title={[c.firstName, c.lastName].filter(Boolean).join(' ')}
        subtitle={`${c.email}${c.phone ? ` · ${c.phone}` : ''}`}
      />
      <section className={`${card} flex flex-col gap-2 p-5 text-sm`} aria-label={t('recruitment.profile')}>
        {c.resume ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>{c.resume.fileName}</span>
            <Status
              s={
                c.resume.scan === 'CLEAN'
                  ? 'COMPLETED'
                  : c.resume.scan === 'PENDING'
                    ? 'SCHEDULED'
                    : 'REJECTED'
              }
            />
            {c.resume.scan === 'CLEAN' && (
              <Button size="sm" variant="secondary" onClick={() => resume.run()}>
                {t('recruitment.openResume')}
              </Button>
            )}
          </div>
        ) : (
          <p className="text-text-muted">{t('recruitment.noResume')}</p>
        )}
        <FormMessages action={resume} />
        {c.parsed?.skills?.length > 0 && (
          <p>
            {t('recruitment.skills')}: {c.parsed.skills.join(', ')}
            {c.parsed.yearsOfExperience
              ? ` · ${t('recruitment.years', { count: c.parsed.yearsOfExperience })}`
              : ''}
          </p>
        )}
        <p className="text-xs text-text-muted">
          {c.consentTalentPool ? t('recruitment.talentPoolYes') : t('recruitment.talentPoolNo')}
          {c.retentionUntil ? ` · ${t('recruitment.keptUntil', { date: c.retentionUntil })}` : ''}
        </p>
      </section>
      <FormMessages action={act} />
      {c.applications.map((a) => (
        <Application key={a.id} a={a} act={act} lang={i18n.language} />
      ))}
    </div>
  );
}

function Application({ a, act, lang }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [iv, setIv] = useState({ start: '', end: '', mode: 'VIDEO', interviewers: [] });
  const [offer, setOffer] = useState({ currency: 'INR', annualCtc: '', joiningDate: '', expiresOn: '' });
  const people = useQuery({ queryKey: ['recruitment', 'interviewers'], queryFn: api.interviewerOptions });
  const active = a.status === 'ACTIVE';
  return (
    <section className={`${card} flex flex-col gap-3 p-5`} aria-label={a.posting}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{a.posting}</h2>
        <span className="flex items-center gap-2">
          <Badge tone="info">{a.stage}</Badge>
          <Status s={a.status === 'ACTIVE' ? 'SCHEDULED' : a.status === 'HIRED' ? 'ACCEPTED' : 'REJECTED'} />
        </span>
      </div>
      {a.coverNote && <p className="whitespace-pre-line text-sm">{a.coverNote}</p>}
      {active && (
        <div className="flex flex-wrap items-end gap-2">
          <SelectField
            label={t('recruitment.moveTo')}
            value={a.stage}
            onChange={(e) => {
              // Read the value now: React resets the controlled select before the request runs.
              const stage = e.target.value;
              act.run({ fn: () => api.moveStage(a.id, stage) });
            }}
          >
            {a.stages.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </SelectField>
          <Field
            label={t('recruitment.rejectReason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={reason.trim().length < 3}
            onClick={() => act.run({ fn: () => api.reject(a.id, reason) })}
          >
            {t('recruitment.rejectApp')}
          </Button>
        </div>
      )}
      {active && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{t('recruitment.scheduleInterview')}</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Field
              label={t('recruitment.start')}
              type="datetime-local"
              value={iv.start}
              onChange={(e) => setIv({ ...iv, start: e.target.value })}
            />
            <Field
              label={t('recruitment.end')}
              type="datetime-local"
              value={iv.end}
              onChange={(e) => setIv({ ...iv, end: e.target.value })}
            />
            <SelectField
              label={t('recruitment.mode')}
              value={iv.mode}
              onChange={(e) => setIv({ ...iv, mode: e.target.value })}
            >
              {['VIDEO', 'ONSITE', 'PHONE'].map((m) => (
                <option key={m} value={m}>
                  {t(`recruitment.modes.${m}`)}
                </option>
              ))}
            </SelectField>
            <div className="flex flex-col gap-1 text-sm font-medium">
              <label htmlFor={`panel-${a.id}`}>{t('recruitment.panel')}</label>
              <select
                id={`panel-${a.id}`}
                multiple
                className="min-h-20 rounded-[var(--radius-control)] border border-border p-1"
                value={iv.interviewers}
                onChange={(e) =>
                  setIv({ ...iv, interviewers: [...e.target.selectedOptions].map((o) => o.value) })
                }
              >
                {(people.data?.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <Button
              size="sm"
              disabled={!iv.start || !iv.end || !iv.interviewers.length}
              onClick={() =>
                act.run({
                  fn: () =>
                    api.scheduleInterview({
                      applicationId: a.id,
                      scheduledStart: new Date(iv.start).toISOString(),
                      scheduledEnd: new Date(iv.end).toISOString(),
                      mode: iv.mode,
                      interviewerEmployeeIds: iv.interviewers,
                    }),
                })
              }
            >
              {t('recruitment.schedule')}
            </Button>
          </div>
        </details>
      )}
      {a.interviews.length > 0 && (
        <ul className="text-sm">
          {a.interviews.map((i) => (
            <li key={i.id}>
              <Link className="underline" to={`/recruitment/interviews/${i.id}`}>
                {t('recruitment.round', { n: i.round })}
              </Link>{' '}
              · {when(i.start, lang)} · <Status s={i.status} />
            </li>
          ))}
        </ul>
      )}
      {active && a.stage === a.stages.at(-1) && !a.offer && (
        <details className="text-sm" open>
          <summary className="cursor-pointer font-medium">{t('recruitment.draftOffer')}</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Field
              label={t('recruitment.currency')}
              maxLength={3}
              value={offer.currency}
              onChange={(e) => setOffer({ ...offer, currency: e.target.value.toUpperCase() })}
            />
            <Field
              label={t('recruitment.ctc')}
              inputMode="decimal"
              value={offer.annualCtc}
              onChange={(e) => setOffer({ ...offer, annualCtc: e.target.value })}
            />
            <Field
              label={t('recruitment.joining')}
              type="date"
              value={offer.joiningDate}
              onChange={(e) => setOffer({ ...offer, joiningDate: e.target.value })}
            />
            <Field
              label={t('recruitment.respondBy')}
              type="date"
              value={offer.expiresOn}
              onChange={(e) => setOffer({ ...offer, expiresOn: e.target.value })}
            />
            <Button
              size="sm"
              onClick={() => act.run({ fn: () => api.createOffer({ applicationId: a.id, ...offer }) })}
            >
              {t('recruitment.saveOffer')}
            </Button>
          </div>
        </details>
      )}
      {a.offer && (
        <p className="text-sm">
          {t('recruitment.offerIs')} <Status s={a.offer.status} />{' '}
          <Link className="underline" to="/recruitment/offers">
            {t('recruitment.tabs.offers')}
          </Link>
        </p>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">{t('recruitment.history')}</summary>
        <ul className="mt-2 flex flex-col gap-1">
          {a.activities.map((x, n) => (
            <li key={n} className="text-text-muted">
              {when(x.at, lang)} · {t(`recruitment.activity.${x.type}`, x.type)}
              {x.from || x.to ? ` · ${x.from ?? ''} → ${x.to ?? ''}` : ''}
              {x.note ? ` · ${x.note}` : ''}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

// ── Interviews ──
export function InterviewsPage() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['recruitment', 'interviews'], queryFn: api.interviews });
  const rows = q.data?.data ?? [];
  return (
    <div className="flex flex-col gap-6">
      <Header title={t('recruitment.tabs.interviews')} subtitle={t('recruitment.interviewsSubtitle')} />
      <section className={card} aria-label={t('recruitment.tabs.interviews')}>
        {rows.length === 0 ? (
          <p className="p-5 text-sm text-text-muted">{t('recruitment.noInterviews')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                <span>
                  <Link to={`/recruitment/interviews/${i.id}`} className="font-medium underline">
                    {i.candidate} · {i.role}
                  </Link>
                  <span className="text-text-muted">
                    {' '}
                    · {t('recruitment.round', { n: i.round })} · {when(i.start, i18n.language)}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {i.onPanel && !i.myFeedbackDone && (
                    <Badge tone="warning">{t('recruitment.feedbackDue')}</Badge>
                  )}
                  <Status s={i.status} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function InterviewPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recruitment', 'interview', id], queryFn: () => api.interview(id) });
  const [f, setF] = useState({ recommendation: 'YES', rating: '3', notes: '' });
  const give = useFormAction(
    () =>
      api.feedback(id, {
        recommendation: f.recommendation,
        rating: Number(f.rating),
        ...(f.notes ? { notes: f.notes } : {}),
      }),
    refresh(t('recruitment.feedbackSaved')),
  );
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  if (!q.data) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  const i = q.data;
  return (
    <div className="flex flex-col gap-6">
      <Header
        title={`${i.candidate} · ${i.role}`}
        subtitle={`${t('recruitment.round', { n: i.round })} · ${when(i.start, i18n.language)} · ${t(`recruitment.modes.${i.mode}`)}${i.locationOrLink ? ` · ${i.locationOrLink}` : ''}`}
      />
      <section className={`${card} flex flex-col gap-2 p-5 text-sm`} aria-label={t('recruitment.panel')}>
        <h2 className="font-semibold">{t('recruitment.panel')}</h2>
        <ul>
          {i.panel.map((p) => (
            <li key={p.employeeId}>
              {p.name} · {p.submitted ? t('recruitment.submitted') : t('recruitment.waiting')}
            </li>
          ))}
        </ul>
      </section>
      <FormMessages action={give} />
      {i.canGiveFeedback && (
        <form
          className={`${card} flex flex-col gap-3 p-5`}
          onSubmit={(e) => {
            e.preventDefault();
            give.run();
          }}
        >
          <h2 className="text-lg font-semibold">{t('recruitment.yourFeedback')}</h2>
          <p className="text-xs text-text-muted">{t('recruitment.blindHint')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <SelectField
              label={t('recruitment.recommendation')}
              value={f.recommendation}
              onChange={(e) => setF({ ...f, recommendation: e.target.value })}
            >
              {['STRONG_YES', 'YES', 'NO', 'STRONG_NO'].map((r) => (
                <option key={r} value={r}>
                  {t(`recruitment.rec.${r}`)}
                </option>
              ))}
            </SelectField>
            <SelectField
              label={t('recruitment.rating')}
              value={f.rating}
              onChange={(e) => setF({ ...f, rating: e.target.value })}
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </SelectField>
          </div>
          <Field
            label={t('recruitment.notes')}
            value={f.notes}
            onChange={(e) => setF({ ...f, notes: e.target.value })}
          />
          <div>
            <Button type="submit" disabled={give.pending}>
              {t('recruitment.submitFeedback')}
            </Button>
          </div>
        </form>
      )}
      {i.feedback.length > 0 && (
        <section className={`${card} flex flex-col gap-2 p-5 text-sm`} aria-label={t('recruitment.feedback')}>
          <h2 className="font-semibold">{t('recruitment.feedback')}</h2>
          {i.feedback.map((x, n) => (
            <div key={n}>
              <p className="font-medium">
                {x.interviewer} · {t(`recruitment.rec.${x.recommendation}`)} · {x.rating}/5
              </p>
              {x.notes && <p className="text-text-muted">{x.notes}</p>}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

// ── Offers ──
export function OffersPage() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recruitment', 'offers'], queryFn: api.offers });
  const les = useQuery({ queryKey: ['org', 'legal-entities'], queryFn: () => orgApi.list('legal-entities') });
  const act = useFormAction(({ fn }) => fn(), refresh());
  const [hired, setHired] = useState(null);
  const hire = useFormAction(
    ({ id }) => api.hire(id, les.data?.data?.[0]?.id),
    (r) => {
      setHired(r);
      refresh()();
      return null;
    },
  );
  const letter = useFormAction(async (id) => openSignedUrl((await api.letterUrl(id)).url));
  return (
    <div className="flex flex-col gap-6">
      <Header title={t('recruitment.tabs.offers')} subtitle={t('recruitment.offersSubtitle')} />
      <FormMessages action={act} />
      <FormMessages action={hire} />
      <FormMessages action={letter} />
      {hired && (
        <Alert tone="success">
          {t('recruitment.hired', { code: hired.employeeCode })}{' '}
          <Link className="underline" to={`/employees/${hired.employeeId}`}>
            {t('recruitment.openEmployee')}
          </Link>
        </Alert>
      )}
      <section className={card} aria-label={t('recruitment.tabs.offers')}>
        <ul className="divide-y divide-slate-100">
          {(q.data?.data ?? []).map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
              <span>
                <span className="font-medium">
                  {o.candidate} · {o.role}
                </span>
                <span className="text-text-muted">
                  {' '}
                  · {money(o.annualCtc, o.currency, i18n.language)} ·{' '}
                  {t('recruitment.joiningOn', { date: o.joiningDate })}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <Status s={o.status} />
                {o.status === 'DRAFT' && o.mine && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => act.run({ fn: () => api.submitOffer(o.id) })}
                  >
                    {t('recruitment.submit')}
                  </Button>
                )}
                {o.status === 'PENDING_APPROVAL' && !o.mine && can('recruitment.offer.approve') && (
                  <Button
                    size="sm"
                    onClick={() => act.run({ fn: () => api.decideOffer(o.id, { decision: 'APPROVED' }) })}
                  >
                    {t('recruitment.approve')}
                  </Button>
                )}
                {o.status === 'APPROVED' && (
                  <Button size="sm" onClick={() => act.run({ fn: () => api.sendOffer(o.id) })}>
                    {t('recruitment.send')}
                  </Button>
                )}
                {o.hasLetter && (
                  <Button size="sm" variant="ghost" onClick={() => letter.run(o.id)}>
                    {t('recruitment.letter')}
                  </Button>
                )}
                {o.status === 'ACCEPTED' && !o.employeeId && can('employee.profile.create') && (
                  <Button size="sm" disabled={!les.data} onClick={() => hire.run({ id: o.id })}>
                    {t('recruitment.hire')}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// ── Careers page settings ──
export function CareersSettingsPage() {
  const { t } = useTranslation();
  const refresh = useRefresh();
  const q = useQuery({ queryKey: ['recruitment', 'careers-page'], queryFn: api.careersPage });
  const [f, setF] = useState(null);
  const form = f ?? q.data;
  const save = useFormAction(
    () =>
      api.setCareersPage({
        enabled: form.enabled,
        headline: form.headline || null,
        intro: form.intro || null,
        privacyNotice: form.privacyNotice,
      }),
    refresh(t('recruitment.careersSaved')),
  );
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  if (!form) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  const set = (k) => (e) =>
    setF({ ...form, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-3xl font-bold">{t('recruitment.careersTitle')}</h1>
        <p className="mt-1 text-sm text-text-muted">
          {t('recruitment.careersAddress')}{' '}
          <a className="underline" href={q.data.url} target="_blank" rel="noreferrer">
            {q.data.url}
          </a>
        </p>
      </header>
      <form
        className={`${card} flex flex-col gap-3 p-5`}
        onSubmit={(e) => {
          e.preventDefault();
          save.run();
        }}
      >
        <FormMessages action={save} />
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={form.enabled} onChange={set('enabled')} />
          {t('recruitment.careersOn')}
        </label>
        <Field label={t('recruitment.headline')} value={form.headline ?? ''} onChange={set('headline')} />
        <Field label={t('recruitment.intro')} value={form.intro ?? ''} onChange={set('intro')} />
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t('recruitment.privacyNotice')}
          <textarea
            className="min-h-28 rounded-[var(--radius-control)] border border-border p-2 font-normal"
            value={form.privacyNotice}
            onChange={set('privacyNotice')}
          />
          {save.errors.privacyNotice && (
            <span className="text-xs text-red-700">{save.errors.privacyNotice}</span>
          )}
        </label>
        <div>
          <Button type="submit" disabled={save.pending}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </div>
  );
}
