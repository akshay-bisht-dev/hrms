import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Download } from 'lucide-react';
import { reportsApi } from '@/services/reports';
import { openSignedUrl } from '@/services/employees';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { useAuth } from '@/context/AuthContext';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, SelectField } from '@/components/ui/field';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';
const TONE = { QUEUED: 'neutral', RUNNING: 'info', READY: 'success', FAILED: 'danger', EXPIRED: 'neutral' };
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

/** Company figures (reports.view) and exports (reports.export, two-step verification). */
export function ReportsPage() {
  const { t } = useTranslation();
  const { can } = useAuth();
  if (!can('reports.view') && !can('reports.export'))
    return <Alert tone="info">{t('reportsPage.noAccess')}</Alert>;
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-3xl font-bold">{t('reportsPage.title')}</h1>
        <p className="mt-1 text-sm text-text-muted">{t('reportsPage.subtitle')}</p>
      </header>
      {can('reports.view') && <Analytics />}
      {can('reports.export') && <Exports />}
    </div>
  );
}

function Analytics() {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['reports', 'analytics'], queryFn: () => reportsApi.analytics(12) });
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  if (!q.data) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  const a = q.data;
  const max = Math.max(1, ...a.series.map((m) => m.headcount));
  const month = (m) =>
    new Intl.DateTimeFormat(i18n.language, { month: 'short', timeZone: 'UTC' }).format(
      new Date(`${m}-01T00:00:00Z`),
    );
  return (
    <section className={`${card} flex flex-col gap-4 p-5`} aria-labelledby="rep-analytics">
      <h2 id="rep-analytics" className="text-lg font-semibold">
        {t('reportsPage.analytics')}
      </h2>
      <dl className="grid gap-3 sm:grid-cols-3">
        <Stat label={t('reportsPage.headcount')} value={a.headcount} />
        <Stat label={t('reportsPage.attrition')} value={`${a.attritionPct}%`} />
        <Stat label={t('reportsPage.joiners')} value={a.series.reduce((n, m) => n + m.joiners, 0)} />
      </dl>
      <figure>
        <figcaption className="mb-2 text-sm text-text-muted">{t('reportsPage.headcountChart')}</figcaption>
        <div className="flex h-32 items-end gap-1" role="img" aria-label={t('reportsPage.headcountChart')}>
          {a.series.map((m) => (
            <div key={m.month} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
              <div
                className="w-full rounded-t bg-primary"
                style={{ height: `${(m.headcount / max) * 100}%`, minHeight: 2 }}
                title={`${m.month}: ${m.headcount}`}
              />
              <span className="text-[10px] text-text-muted">{month(m.month)}</span>
            </div>
          ))}
        </div>
      </figure>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-semibold">{t('reportsPage.byDepartment')}</h3>
          <ul className="text-sm">
            {a.byDepartment.slice(0, 8).map((d) => (
              <li key={d.name} className="flex justify-between">
                <span>{d.name}</span>
                <span className="tabular-nums">{d.count}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">{t('reportsPage.leave90')}</h3>
          {a.leaveDays90d.length === 0 ? (
            <p className="text-sm text-text-muted">{t('reportsPage.noLeave')}</p>
          ) : (
            <ul className="text-sm">
              {a.leaveDays90d.map((l) => (
                <li key={l.leaveType} className="flex justify-between">
                  <span>{l.leaveType}</span>
                  <span className="tabular-nums">{t('reportsPage.days', { days: l.days })}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-[var(--radius-control)] border border-border p-3">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Exports() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const catalog = useQuery({ queryKey: ['reports', 'catalog'], queryFn: reportsApi.catalog });
  const list = useQuery({
    queryKey: ['reports', 'exports'],
    queryFn: reportsApi.exports,
    // Check again while something is still being built.
    refetchInterval: (query) =>
      query.state.data?.data?.some((e) => ['QUEUED', 'RUNNING'].includes(e.status)) ? 2000 : false,
  });
  const [report, setReport] = useState('employees');
  const [p, setP] = useState({ status: 'ACTIVE', from: daysAgo(30), to: today(), asOf: today() });
  const paramsFor = (k) =>
    k === 'employees'
      ? { status: p.status }
      : k === 'leave-balances'
        ? { asOf: p.asOf }
        : { from: p.from, to: p.to };
  const ask = useFormAction(
    () => reportsApi.request(report, paramsFor(report)),
    () => {
      qc.invalidateQueries({ queryKey: ['reports', 'exports'] });
      return t('reportsPage.queued');
    },
  );
  const download = useFormAction(async (id) => openSignedUrl((await reportsApi.download(id)).url));
  const available = (catalog.data?.data ?? []).filter((r) => r.available);
  const when = (d) =>
    d ? new Date(d).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  return (
    <section className={`${card} flex flex-col gap-4 p-5`} aria-labelledby="rep-exports">
      <h2 id="rep-exports" className="text-lg font-semibold">
        {t('reportsPage.exports')}
      </h2>
      <p className="text-sm text-text-muted">{t('reportsPage.exportsHint')}</p>
      <FormMessages action={ask} />
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          ask.run();
        }}
      >
        <SelectField
          label={t('reportsPage.report')}
          value={report}
          onChange={(e) => setReport(e.target.value)}
        >
          {available.map((r) => (
            <option key={r.key} value={r.key}>
              {r.label}
            </option>
          ))}
        </SelectField>
        {report === 'employees' && (
          <SelectField
            label={t('reportsPage.people')}
            value={p.status}
            onChange={(e) => setP({ ...p, status: e.target.value })}
          >
            <option value="ACTIVE">{t('reportsPage.current')}</option>
            <option value="ALL">{t('reportsPage.everyone')}</option>
          </SelectField>
        )}
        {report === 'leave-balances' && (
          <Field
            label={t('reportsPage.asOf')}
            type="date"
            value={p.asOf}
            onChange={(e) => setP({ ...p, asOf: e.target.value })}
          />
        )}
        {['attendance', 'work-hours'].includes(report) && (
          <>
            <Field
              label={t('reportsPage.from')}
              type="date"
              value={p.from}
              onChange={(e) => setP({ ...p, from: e.target.value })}
            />
            <Field
              label={t('reportsPage.to')}
              type="date"
              value={p.to}
              onChange={(e) => setP({ ...p, to: e.target.value })}
              error={ask.errors.to}
            />
          </>
        )}
        <Button type="submit" disabled={ask.pending || !available.length}>
          {t('reportsPage.export')}
        </Button>
      </form>
      <FormMessages action={download} />
      {(list.data?.data ?? []).length === 0 ? (
        <p className="text-sm text-text-muted">{t('reportsPage.noExports')}</p>
      ) : (
        <ul className="divide-y divide-slate-100 text-sm">
          {list.data.data.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span>
                <span className="font-medium">{e.label}</span>
                <span className="text-text-muted"> · {when(e.createdAt)}</span>
                {e.status === 'READY' && (
                  <span className="text-text-muted">
                    {' '}
                    · {t('reportsPage.rows', { count: e.rowCount ?? 0 })}
                  </span>
                )}
              </span>
              <span className="flex items-center gap-2">
                <Badge tone={TONE[e.status]}>{t(`reportsPage.status.${e.status}`)}</Badge>
                {e.status === 'READY' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={download.pending}
                    onClick={() => download.run(e.id)}
                    aria-label={t('reportsPage.downloadFor', { name: e.label })}
                  >
                    <Download aria-hidden="true" className="size-4" />
                    {t('reportsPage.download')}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
