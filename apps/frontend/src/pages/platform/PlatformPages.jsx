import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { platformApi, platformSession } from '@/services/platform';
import { money } from '@/services/billing';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, SelectField } from '@/components/ui/field';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';
const STATUSES = ['TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'];
const TONE = {
  TRIAL: 'info',
  ACTIVE: 'success',
  PAST_DUE: 'warning',
  SUSPENDED: 'danger',
  CANCELLED: 'danger',
};
const TABS = ['companies', 'plans', 'events', 'audit'];

const useToken = () => useSyncExternalStore(platformSession.subscribe, platformSession.get);

/**
 * Super Admin console: a separate sign-in (password and two-step code every time), a 15-minute token in memory,
 * and no access to any company's own data.
 */
export function PlatformConsole() {
  const { t } = useTranslation();
  const token = useToken();
  const qc = useQueryClient();
  const [tab, setTab] = useState('companies');
  useEffect(() => {
    if (!token) qc.removeQueries({ queryKey: ['platform'] });
  }, [token, qc]);
  return (
    <div className="min-h-screen bg-background">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-white">
              {t('platform.badge')}
            </span>
            <span className="font-semibold">{t('platform.title')}</span>
          </div>
          {token && (
            <Button size="sm" variant="ghost" onClick={() => platformSession.set(null)}>
              {t('nav.signOut')}
            </Button>
          )}
        </div>
      </header>
      <main id="main" className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-8">
        {!token ? (
          <PlatformLogin />
        ) : (
          <>
            <nav aria-label={t('platform.sections')} className="flex flex-wrap gap-2">
              {TABS.map((k) => (
                <Button
                  key={k}
                  size="sm"
                  variant={tab === k ? 'primary' : 'secondary'}
                  aria-current={tab === k ? 'page' : undefined}
                  onClick={() => setTab(k)}
                >
                  {t(`platform.tabs.${k}`)}
                </Button>
              ))}
            </nav>
            {tab === 'companies' && <Companies />}
            {tab === 'plans' && <Plans />}
            {tab === 'events' && <Events />}
            {tab === 'audit' && <AuditLog />}
          </>
        )}
      </main>
    </div>
  );
}

function PlatformLogin() {
  const { t } = useTranslation();
  const [f, setF] = useState({ email: '', password: '', code: '' });
  const action = useFormAction(platformApi.login, (r) => {
    platformSession.set(r.accessToken);
    return null;
  });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className={`${card} mx-auto flex w-full max-w-sm flex-col gap-4 p-6`}
      onSubmit={(e) => {
        e.preventDefault();
        action.run(f);
      }}
    >
      <h1 className="text-xl font-semibold">{t('platform.signIn')}</h1>
      <p className="text-sm text-text-muted">{t('platform.signInHint')}</p>
      <FormMessages action={action} />
      <Field
        label={t('auth.email')}
        type="email"
        autoComplete="username"
        required
        value={f.email}
        onChange={set('email')}
        error={action.errors.email}
      />
      <Field
        label={t('auth.password')}
        type="password"
        autoComplete="current-password"
        required
        value={f.password}
        onChange={set('password')}
        error={action.errors.password}
      />
      <Field
        label={t('platform.code')}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        value={f.code}
        onChange={set('code')}
        error={action.errors.code}
      />
      <Button type="submit" disabled={action.pending}>
        {t('platform.signInButton')}
      </Button>
    </form>
  );
}

function Companies() {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState({ q: '', status: '' });
  const [applied, setApplied] = useState(filter);
  const [open, setOpen] = useState(null);
  const q = useQuery({
    queryKey: ['platform', 'tenants', applied],
    queryFn: () => platformApi.tenants(applied),
  });
  const date = (d) => (d ? new Date(d).toLocaleDateString(i18n.language, { dateStyle: 'medium' }) : '—');
  return (
    <section className="flex flex-col gap-4" aria-labelledby="platform-companies">
      <h1 id="platform-companies" className="text-2xl font-bold">
        {t('platform.tabs.companies')}
      </h1>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(filter);
        }}
      >
        <Field
          label={t('platform.search')}
          value={filter.q}
          onChange={(e) => setFilter({ ...filter, q: e.target.value })}
        />
        <SelectField
          label={t('platform.status')}
          value={filter.status}
          onChange={(e) => setFilter({ ...filter, status: e.target.value })}
        >
          <option value="">{t('platform.allStatuses')}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`billing.status.${s}`)}
            </option>
          ))}
        </SelectField>
        <Button type="submit" variant="secondary">
          {t('platform.apply')}
        </Button>
      </form>
      {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
      {q.data && (
        <>
          <p className="text-sm text-text-muted">
            {STATUSES.map((s) => `${t(`billing.status.${s}`)}: ${q.data.counts[s] ?? 0}`).join(' · ')}
          </p>
          <div className={`${card} overflow-x-auto`}>
            <table className="w-full text-start text-sm">
              <thead className="text-text-muted">
                <tr>
                  <th className="text-start px-4 py-2 font-medium">{t('platform.company')}</th>
                  <th className="text-start px-4 py-2 font-medium">{t('platform.status')}</th>
                  <th className="text-start px-4 py-2 font-medium">{t('billing.plan')}</th>
                  <th className="text-start px-4 py-2 font-medium">{t('platform.country')}</th>
                  <th className="px-4 py-2 text-end font-medium">{t('billing.activeEmployees')}</th>
                  <th className="text-start px-4 py-2 font-medium">{t('platform.created')}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.data.map((c) => (
                  <tr key={c.id} className="border-t border-border">
                    <td className="px-4 py-2">
                      <button type="button" className="font-medium underline" onClick={() => setOpen(c.id)}>
                        {c.name}
                      </button>
                    </td>
                    <td className="px-4 py-2">
                      <Badge tone={TONE[c.status]}>{t(`billing.status.${c.status}`)}</Badge>
                    </td>
                    <td className="px-4 py-2">{c.plan?.name ?? '—'}</td>
                    <td className="px-4 py-2">{c.countryCode}</td>
                    <td className="px-4 py-2 text-end tabular-nums">{c.activeEmployees ?? '—'}</td>
                    <td className="px-4 py-2">{date(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {open && <CompanyDetail id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function CompanyDetail({ id, onClose }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['platform', 'tenant', id], queryFn: () => platformApi.tenant(id) });
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('7');
  const done = (msg) => () => {
    qc.invalidateQueries({ queryKey: ['platform'] });
    setReason('');
    return msg;
  };
  const suspend = useFormAction(() => platformApi.suspend(id, reason), done(t('platform.suspended')));
  const reactivate = useFormAction(
    () => platformApi.reactivate(id, { reason, trialDays: Number(days) }),
    done(t('platform.reactivated')),
  );
  const extend = useFormAction(
    () => platformApi.extendTrial(id, { reason, days: Number(days) }),
    done(t('platform.extended')),
  );
  const date = (d) =>
    d ? new Date(d).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  if (q.isPending) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  const c = q.data;
  return (
    <section className={`${card} flex flex-col gap-4 p-5`} aria-labelledby="platform-detail">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="platform-detail" className="text-xl font-semibold">
          {c.name} <Badge tone={TONE[c.status]}>{t(`billing.status.${c.status}`)}</Badge>
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
      {c.statusReason && <p className="text-sm">{c.statusReason}</p>}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-text-muted">{t('billing.plan')}</dt>
          <dd>{c.plan?.name ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-text-muted">{t('platform.members')}</dt>
          <dd>{c.members}</dd>
        </div>
        <div>
          <dt className="text-text-muted">{t('billing.trialEnds')}</dt>
          <dd>{date(c.trialEndsAt)}</dd>
        </div>
      </dl>
      <p className="text-xs text-text-muted">{t('platform.noCompanyData')}</p>

      <div className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-border p-4">
        <h3 className="font-semibold">{t('platform.actions')}</h3>
        <FormMessages action={suspend} />
        <FormMessages action={reactivate} />
        <FormMessages action={extend} />
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label={t('platform.reason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            hint={t('platform.reasonHint')}
          />
          <Field
            label={t('platform.days')}
            type="number"
            min="1"
            max="60"
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {c.status !== 'SUSPENDED' && (
            <Button
              variant="destructive"
              size="sm"
              disabled={reason.trim().length < 5 || suspend.pending}
              onClick={() => suspend.run()}
            >
              {t('platform.suspend')}
            </Button>
          )}
          {['SUSPENDED', 'CANCELLED'].includes(c.status) && (
            <Button
              size="sm"
              disabled={reason.trim().length < 5 || reactivate.pending}
              onClick={() => reactivate.run()}
            >
              {t('platform.reactivate')}
            </Button>
          )}
          {c.status === 'TRIAL' && (
            <Button
              size="sm"
              variant="secondary"
              disabled={reason.trim().length < 5 || extend.pending}
              onClick={() => extend.run()}
            >
              {t('platform.extendTrial')}
            </Button>
          )}
        </div>
      </div>

      {c.invoices.length > 0 && (
        <div>
          <h3 className="mb-2 font-semibold">{t('billing.invoices')}</h3>
          <ul className="text-sm">
            {c.invoices.map((i) => (
              <li key={i.number ?? i.issuedAt}>
                {i.number ?? '—'} · {money(i.total, i.currency, i18n.language)} · {i.status}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3 className="mb-2 font-semibold">{t('platform.history')}</h3>
        {c.actions.length === 0 ? (
          <p className="text-sm text-text-muted">{t('platform.noHistory')}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {c.actions.map((a, n) => (
              <li key={n}>
                <span className="text-text-muted">{date(a.at)}</span> · {a.action}
                {a.changes?.reason ? ` · ${a.changes.reason}` : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function Plans() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['platform', 'plans'], queryFn: platformApi.plans });
  const [price, setPrice] = useState({ planId: '', currency: 'USD', interval: 'MONTH', unitAmount: '' });
  const action = useFormAction(
    () =>
      platformApi.setPrice(price.planId, {
        currency: price.currency.toUpperCase(),
        interval: price.interval,
        unitAmount: price.unitAmount,
      }),
    () => {
      qc.invalidateQueries({ queryKey: ['platform', 'plans'] });
      return t('platform.priceSaved');
    },
  );
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  const plans = q.data?.data ?? [];
  return (
    <section className="flex flex-col gap-4" aria-labelledby="platform-plans">
      <h1 id="platform-plans" className="text-2xl font-bold">
        {t('platform.tabs.plans')}
      </h1>
      <ul className="grid gap-4 sm:grid-cols-2">
        {plans.map((p) => (
          <li key={p.id} className={`${card} p-4 text-sm`}>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">
                {p.name} <span className="text-text-muted">({p.code})</span>
              </h2>
              {!p.isPublic && <Badge>{t('platform.private')}</Badge>}
            </div>
            <p className="text-text-muted">{t('platform.planCompanies', { count: p.companies })}</p>
            <ul className="mt-2">
              {p.prices.map((x) => (
                <li key={`${x.currency}-${x.interval}`}>
                  {money(x.unitAmount, x.currency, i18n.language)} /{' '}
                  {t(x.interval === 'MONTH' ? 'billing.monthly' : 'billing.yearly')}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <form
        className={`${card} flex flex-col gap-3 p-4`}
        onSubmit={(e) => {
          e.preventDefault();
          action.run();
        }}
      >
        <h2 className="font-semibold">{t('platform.setPrice')}</h2>
        <p className="text-xs text-text-muted">{t('platform.priceHint')}</p>
        <FormMessages action={action} />
        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            label={t('billing.plan')}
            required
            value={price.planId}
            onChange={(e) => setPrice({ ...price, planId: e.target.value })}
          >
            <option value="">—</option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
          <Field
            label={t('platform.currency')}
            maxLength={3}
            value={price.currency}
            onChange={(e) => setPrice({ ...price, currency: e.target.value })}
            error={action.errors.currency}
          />
          <SelectField
            label={t('billing.interval')}
            value={price.interval}
            onChange={(e) => setPrice({ ...price, interval: e.target.value })}
          >
            <option value="MONTH">{t('billing.monthly')}</option>
            <option value="YEAR">{t('billing.yearly')}</option>
          </SelectField>
          <Field
            label={t('platform.amount')}
            inputMode="decimal"
            value={price.unitAmount}
            onChange={(e) => setPrice({ ...price, unitAmount: e.target.value })}
            error={action.errors.unitAmount}
          />
          <Button type="submit" disabled={!price.planId || action.pending}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </section>
  );
}

function Events() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['platform', 'events'], queryFn: platformApi.webhookEvents });
  return (
    <section className="flex flex-col gap-3" aria-labelledby="platform-events">
      <h1 id="platform-events" className="text-2xl font-bold">
        {t('platform.tabs.events')}
      </h1>
      <p className="text-sm text-text-muted">{t('platform.eventsHint')}</p>
      {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
      {q.data &&
        (q.data.data.length === 0 ? (
          <p className="text-sm">{t('platform.noEvents')}</p>
        ) : (
          <ul className="text-sm">
            {q.data.data.map((e) => (
              <li key={e.id}>
                {new Date(e.createdAt).toLocaleString(i18n.language)} · {e.type} · <code>{e.eventId}</code>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}

function AuditLog() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['platform', 'audit'], queryFn: platformApi.audit });
  return (
    <section className="flex flex-col gap-3" aria-labelledby="platform-audit">
      <h1 id="platform-audit" className="text-2xl font-bold">
        {t('platform.tabs.audit')}
      </h1>
      {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
      {q.data && (
        <ul className="flex flex-col gap-1 text-sm">
          {q.data.data.map((a, n) => (
            <li key={n}>
              <span className="text-text-muted">{new Date(a.at).toLocaleString(i18n.language)}</span> ·{' '}
              {a.action}
              {a.changes?.reason ? ` · ${a.changes.reason}` : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
