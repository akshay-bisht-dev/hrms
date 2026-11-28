import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { privacyApi } from '@/services/privacy';
import { openSignedUrl } from '@/services/employees';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { useAuth } from '@/context/AuthContext';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, SelectField } from '@/components/ui/field';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';
const TYPES = ['ACCESS', 'PORTABILITY', 'CORRECTION', 'ERASURE', 'OBJECTION', 'RESTRICTION', 'GRIEVANCE'];
const TONE = { RECEIVED: 'info', IN_PROGRESS: 'warning', COMPLETED: 'success', REJECTED: 'danger' };
const useDate = () => {
  const { i18n } = useTranslation();
  return (d) => (d ? new Date(d).toLocaleDateString(i18n.language, { dateStyle: 'medium' }) : '—');
};

function StatusBadge({ r }) {
  const { t } = useTranslation();
  return (
    <span className="flex gap-1">
      <Badge tone={TONE[r.status]}>{t(`privacy.status.${r.status}`)}</Badge>
      {r.overdue && <Badge tone="danger">{t('privacy.overdue')}</Badge>}
    </span>
  );
}

/** Anyone: ask about your own data, follow your requests, and download your copy. */
export function MyPrivacyPage() {
  const { t } = useTranslation();
  const date = useDate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['privacy', 'mine'], queryFn: privacyApi.mine, refetchOnMount: 'always' });
  const [f, setF] = useState({ type: 'ACCESS', details: '' });
  const create = useFormAction(
    () => privacyApi.createOwn({ type: f.type, ...(f.details ? { details: f.details } : {}) }),
    () => {
      qc.invalidateQueries({ queryKey: ['privacy', 'mine'] });
      setF({ type: 'ACCESS', details: '' });
      return t('privacy.sent');
    },
  );
  const download = useFormAction(async (id) => openSignedUrl((await privacyApi.download(id)).url));
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-3xl font-bold">{t('privacy.myTitle')}</h1>
        <p className="mt-1 text-sm text-text-muted">{t('privacy.mySubtitle')}</p>
      </header>
      <form
        className={`${card} flex flex-col gap-3 p-5`}
        onSubmit={(e) => {
          e.preventDefault();
          create.run();
        }}
      >
        <h2 className="text-lg font-semibold">{t('privacy.newRequest')}</h2>
        <FormMessages action={create} />
        <SelectField
          label={t('privacy.type')}
          value={f.type}
          onChange={(e) => setF({ ...f, type: e.target.value })}
        >
          {TYPES.map((x) => (
            <option key={x} value={x}>
              {t(`privacy.types.${x}`)}
            </option>
          ))}
        </SelectField>
        <p className="text-xs text-text-muted">{t(`privacy.typeHelp.${f.type}`)}</p>
        <Field
          label={t('privacy.details')}
          value={f.details}
          maxLength={2000}
          onChange={(e) => setF({ ...f, details: e.target.value })}
          hint={t('privacy.detailsHint')}
        />
        <div>
          <Button type="submit" disabled={create.pending}>
            {t('privacy.send')}
          </Button>
        </div>
      </form>
      <section className={card} aria-label={t('privacy.myRequests')}>
        <FormMessages action={download} />
        {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
        {(q.data?.data ?? []).length === 0 ? (
          <p className="p-5 text-sm text-text-muted">{t('privacy.noRequests')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.data.data.map((r) => (
              <li key={r.id} className="flex flex-col gap-1 px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{t(`privacy.types.${r.type}`)}</span>
                  <StatusBadge r={r} />
                </div>
                <span className="text-text-muted">
                  {t('privacy.sentOn', { date: date(r.createdAt) })} ·{' '}
                  {t('privacy.dueBy', { date: date(r.dueAt), regime: r.regimeLabel })}
                </span>
                {r.decisionNote && <p>{r.decisionNote}</p>}
                {r.hasExport && r.status === 'COMPLETED' && (
                  <div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={download.pending}
                      onClick={() => download.run(r.id)}
                    >
                      {t('privacy.downloadMyData')}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Handlers (privacy.requests.manage): requests in scope, by due date. */
export function PrivacyRequestsPage() {
  const { t } = useTranslation();
  const { can } = useAuth();
  const date = useDate();
  const q = useQuery({
    queryKey: ['privacy', 'list'],
    queryFn: () => privacyApi.list(),
    enabled: can('privacy.requests.manage'),
  });
  const regimes = useQuery({ queryKey: ['privacy', 'regimes'], queryFn: privacyApi.regimes });
  const [open, setOpen] = useState(null);
  if (!can('privacy.requests.manage')) return <Alert tone="info">{t('privacy.noAccess')}</Alert>;
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-3xl font-bold">{t('privacy.title')}</h1>
        <p className="mt-1 text-sm text-text-muted">{t('privacy.subtitle')}</p>
      </header>
      {regimes.data && !regimes.data.legallyReviewed && (
        <Alert tone="warning">{t('privacy.provisional')}</Alert>
      )}
      <RecordForm />
      {open && <Detail id={open} onClose={() => setOpen(null)} />}
      <section className={card} aria-label={t('privacy.title')}>
        {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
        {(q.data?.data ?? []).length === 0 ? (
          <p className="p-5 text-sm text-text-muted">{t('privacy.noRequests')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.data.data.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                <span>
                  <button type="button" className="font-medium underline" onClick={() => setOpen(r.id)}>
                    {t(`privacy.types.${r.type}`)} · {r.employeeName ?? r.requesterEmail}
                  </button>
                  <span className="text-text-muted">
                    {' '}
                    · {t('privacy.dueBy', { date: date(r.dueAt), regime: r.regimeLabel })}
                  </span>
                </span>
                <StatusBadge r={r} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RecordForm() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [show, setShow] = useState(false);
  const [f, setF] = useState({
    type: 'ACCESS',
    requesterEmail: '',
    employeeId: '',
    receivedOn: '',
    details: '',
  });
  const save = useFormAction(
    () =>
      privacyApi.record({
        type: f.type,
        requesterEmail: f.requesterEmail,
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.receivedOn ? { receivedOn: f.receivedOn } : {}),
        ...(f.details ? { details: f.details } : {}),
      }),
    () => {
      qc.invalidateQueries({ queryKey: ['privacy', 'list'] });
      setShow(false);
      return t('privacy.recorded');
    },
  );
  if (!show)
    return (
      <div className="flex flex-col gap-2">
        <FormMessages action={save} />
        <div>
          <Button variant="secondary" onClick={() => setShow(true)}>
            {t('privacy.record')}
          </Button>
        </div>
      </div>
    );
  return (
    <form
      className={`${card} flex flex-col gap-3 p-5`}
      onSubmit={(e) => {
        e.preventDefault();
        save.run();
      }}
    >
      <h2 className="text-lg font-semibold">{t('privacy.record')}</h2>
      <FormMessages action={save} />
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label={t('privacy.type')}
          value={f.type}
          onChange={(e) => setF({ ...f, type: e.target.value })}
        >
          {TYPES.map((x) => (
            <option key={x} value={x}>
              {t(`privacy.types.${x}`)}
            </option>
          ))}
        </SelectField>
        <Field
          label={t('privacy.requesterEmail')}
          type="email"
          required
          value={f.requesterEmail}
          onChange={(e) => setF({ ...f, requesterEmail: e.target.value })}
          error={save.errors.requesterEmail}
        />
        <Field
          label={t('privacy.employeeId')}
          value={f.employeeId}
          onChange={(e) => setF({ ...f, employeeId: e.target.value })}
          hint={t('privacy.employeeIdHint')}
          error={save.errors.employeeId}
        />
        <Field
          label={t('privacy.receivedOn')}
          type="date"
          value={f.receivedOn}
          onChange={(e) => setF({ ...f, receivedOn: e.target.value })}
          error={save.errors.receivedOn}
        />
      </div>
      <Field
        label={t('privacy.details')}
        value={f.details}
        onChange={(e) => setF({ ...f, details: e.target.value })}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={save.pending}>
          {t('common.save')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setShow(false)}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function Detail({ id, onClose }) {
  const { t } = useTranslation();
  const date = useDate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['privacy', 'one', id], queryFn: () => privacyApi.get(id) });
  const r = q.data;
  const plan = useQuery({
    queryKey: ['privacy', 'plan', id],
    queryFn: () => privacyApi.erasurePlan(id),
    enabled: r?.type === 'ERASURE' && r?.status === 'IN_PROGRESS',
  });
  const [close, setClose] = useState({ outcome: 'FULFILLED', note: '' });
  const refresh = (msg) => () => {
    qc.invalidateQueries({ queryKey: ['privacy'] });
    return msg;
  };
  const start = useFormAction(() => privacyApi.start(id), refresh(t('privacy.started')));
  const build = useFormAction(() => privacyApi.buildExport(id), refresh(t('privacy.exportBuilt')));
  const erase = useFormAction(() => privacyApi.erase(id), refresh(t('privacy.erased')));
  const done = useFormAction(() => privacyApi.close(id, close), refresh(t('privacy.closed')));
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  if (!r) return null;
  const openState = ['RECEIVED', 'IN_PROGRESS'].includes(r.status);
  return (
    <section className={`${card} flex flex-col gap-3 p-5`} aria-labelledby="dsr-detail">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="dsr-detail" className="text-lg font-semibold">
          {t(`privacy.types.${r.type}`)} · {r.employeeName ?? r.requesterEmail}
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
      <StatusBadge r={r} />
      <p className="text-sm text-text-muted">
        {t('privacy.receivedFrom', { email: r.requesterEmail, date: date(r.createdAt) })} ·{' '}
        {t('privacy.dueBy', { date: date(r.dueAt), regime: r.regimeLabel })}
      </p>
      {r.details && <p className="text-sm">{r.details}</p>}
      {[start, build, erase, done].map((a, i) => (
        <FormMessages key={i} action={a} />
      ))}
      {r.status === 'RECEIVED' && (
        <div>
          <Button size="sm" disabled={start.pending} onClick={() => start.run()}>
            {t('privacy.start')}
          </Button>
        </div>
      )}
      {r.status === 'IN_PROGRESS' && ['ACCESS', 'PORTABILITY'].includes(r.type) && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={build.pending} onClick={() => build.run()}>
            {r.hasExport ? t('privacy.rebuildExport') : t('privacy.buildExport')}
          </Button>
          {r.hasExport && <span className="text-sm text-text-muted">{t('privacy.exportReady')}</span>}
        </div>
      )}
      {r.status === 'IN_PROGRESS' && r.type === 'ERASURE' && plan.data && (
        <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border p-3 text-sm">
          <p className="font-semibold">{t('privacy.erasurePlan')}</p>
          {!plan.data.allowed && <Alert tone="warning">{plan.data.reason}</Alert>}
          <p>{t('privacy.removes', plan.data.removes)}</p>
          <p className="text-text-muted">{t('privacy.keeps')}</p>
          <ul className="list-disc ps-5 text-text-muted">
            {plan.data.keeps.legalHolds.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <div>
            <Button
              size="sm"
              variant="destructive"
              disabled={!plan.data.allowed || erase.pending}
              onClick={() => erase.run()}
            >
              {t('privacy.erase')}
            </Button>
          </div>
        </div>
      )}
      {openState && (
        <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border p-3">
          <p className="text-sm font-semibold">{t('privacy.closeHeading')}</p>
          <div className="flex flex-wrap items-end gap-3">
            <SelectField
              label={t('privacy.outcome')}
              value={close.outcome}
              onChange={(e) => setClose({ ...close, outcome: e.target.value })}
            >
              {['FULFILLED', 'PARTIALLY_FULFILLED', 'REFUSED'].map((o) => (
                <option key={o} value={o}>
                  {t(`privacy.outcomes.${o}`)}
                </option>
              ))}
            </SelectField>
            <Field
              label={t('privacy.noteToPerson')}
              value={close.note}
              onChange={(e) => setClose({ ...close, note: e.target.value })}
              error={done.errors.note}
            />
            <Button size="sm" disabled={done.pending} onClick={() => done.run()}>
              {t('privacy.closeRequest')}
            </Button>
          </div>
        </div>
      )}
      {r.decisionNote && (
        <p className="text-sm">
          {t('privacy.outcomeWas', { outcome: t(`privacy.outcomes.${r.outcome}`), note: r.decisionNote })}
        </p>
      )}
    </section>
  );
}
