import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { billingApi, money } from '@/services/billing';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { useAuth } from '@/context/AuthContext';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SelectField } from '@/components/ui/field';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';
const STATUS_TONE = {
  TRIAL: 'info',
  ACTIVE: 'success',
  PAST_DUE: 'warning',
  SUSPENDED: 'danger',
  CANCELLED: 'danger',
};
const INVOICE_TONE = {
  PAID: 'success',
  OPEN: 'warning',
  VOID: 'neutral',
  UNCOLLECTIBLE: 'danger',
  DRAFT: 'neutral',
};

/** Plan, subscription, invoices and usage. Paying happens on the provider's hosted pages (no card data here). */
export function BillingPage() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const [params] = useSearchParams();
  const q = useQuery({
    queryKey: ['billing'],
    queryFn: billingApi.overview,
    enabled: can('subscription.manage'),
    refetchOnMount: 'always',
  });
  if (!can('subscription.manage')) return <Alert tone="info">{t('billing.noAccess')}</Alert>;
  if (q.isPending) return <p className="text-sm text-text-muted">{t('common.loading')}</p>;
  if (q.isError) return <Alert tone="error">{errorMessage(q.error, t)}</Alert>;
  const b = q.data;
  const date = (d) => (d ? new Date(d).toLocaleDateString(i18n.language, { dateStyle: 'medium' }) : '—');
  const checkout = params.get('checkout');

  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-3xl font-bold">{t('billing.title')}</h1>
        <p className="mt-1 text-sm text-text-muted">{t('billing.subtitle')}</p>
      </header>
      {checkout === 'done' && <Alert tone="success">{t('billing.checkoutDone')}</Alert>}
      {checkout === 'cancelled' && <Alert tone="info">{t('billing.checkoutCancelled')}</Alert>}

      <section className={`${card} flex flex-col gap-3 p-5`} aria-labelledby="billing-status">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="billing-status" className="text-lg font-semibold">
            {t('billing.statusHeading')}
          </h2>
          <Badge tone={STATUS_TONE[b.status]} withDot>
            {t(`billing.status.${b.status}`)}
          </Badge>
        </div>
        {b.statusReason && <p className="text-sm">{b.statusReason}</p>}
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <Row label={t('billing.plan')} value={b.plan?.name ?? '—'} />
          <Row label={t('billing.activeEmployees')} value={b.activeEmployees} />
          {b.status === 'TRIAL' && <Row label={t('billing.trialEnds')} value={date(b.trialEndsAt)} />}
          {b.status === 'PAST_DUE' && <Row label={t('billing.graceEnds')} value={date(b.graceEndsAt)} />}
          {b.subscription && (
            <>
              <Row label={t('billing.seats')} value={b.subscription.seats} />
              <Row label={t('billing.renews')} value={date(b.subscription.currentPeriodEnd)} />
              {b.subscription.cancelAt && (
                <Row label={t('billing.endsOn')} value={date(b.subscription.cancelAt)} />
              )}
            </>
          )}
        </dl>
        {b.subscription && <PortalButton onlinePayment={b.onlinePayment} />}
      </section>

      {!b.onlinePayment && <Alert tone="info">{t('billing.offline')}</Alert>}
      {(!b.subscription || ['SUSPENDED', 'CANCELLED'].includes(b.status)) && (
        <Plans plans={b.plans} currency={b.currency} current={b.plan?.code} disabled={!b.onlinePayment} />
      )}

      <section className={`${card} p-5`} aria-labelledby="billing-invoices">
        <h2 id="billing-invoices" className="mb-3 text-lg font-semibold">
          {t('billing.invoices')}
        </h2>
        {b.invoices.length === 0 ? (
          <p className="text-sm text-text-muted">{t('billing.noInvoices')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="text-text-muted">
                <tr>
                  <th className="text-start py-2 pe-4 font-medium">{t('billing.invoiceNumber')}</th>
                  <th className="text-start py-2 pe-4 font-medium">{t('billing.invoiceDate')}</th>
                  <th className="py-2 pe-4 text-end font-medium">{t('billing.invoiceTotal')}</th>
                  <th className="text-start py-2 font-medium">{t('billing.invoiceStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {b.invoices.map((i) => (
                  <tr key={i.id} className="border-t border-border">
                    <td className="py-2 pe-4">{i.number ?? '—'}</td>
                    <td className="py-2 pe-4">{date(i.issuedAt)}</td>
                    <td className="py-2 pe-4 text-end tabular-nums">
                      {money(i.total, i.currency, i18n.language)}
                    </td>
                    <td className="py-2">
                      <Badge tone={INVOICE_TONE[i.status] ?? 'neutral'}>
                        {t(`billing.invoice.${i.status}`, i.status)}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {b.usage && (
        <section className={`${card} p-5`} aria-labelledby="billing-usage">
          <h2 id="billing-usage" className="mb-3 text-lg font-semibold">
            {t('billing.usage', { date: date(b.usage.date) })}
          </h2>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
            <Row label={t('billing.activeEmployees')} value={b.usage.activeEmployees} />
            <Row label={t('billing.monitored')} value={b.usage.monitoredEmployees} />
            <Row
              label={t('billing.storage')}
              value={new Intl.NumberFormat(i18n.language, {
                style: 'unit',
                unit: 'megabyte',
                maximumFractionDigits: 1,
              }).format(b.usage.storageBytes / 1_000_000)}
            />
          </dl>
        </section>
      )}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between gap-3 sm:block">
      <dt className="text-text-muted">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

function PortalButton({ onlinePayment }) {
  const { t } = useTranslation();
  const action = useFormAction(billingApi.portal, (r) => {
    window.location.assign(r.url);
    return null;
  });
  return (
    <div className="flex flex-col gap-2">
      <FormMessages action={action} />
      <div>
        <Button variant="secondary" onClick={() => action.run()} disabled={!onlinePayment || action.pending}>
          {t('billing.manage')}
        </Button>
      </div>
    </div>
  );
}

function Plans({ plans, currency, current, disabled }) {
  const { t, i18n } = useTranslation();
  const [interval, setInterval] = useState('MONTH');
  const action = useFormAction(billingApi.checkout, (r) => {
    window.location.assign(r.url);
    return null;
  });
  return (
    <section className={`${card} flex flex-col gap-4 p-5`} aria-labelledby="billing-plans">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="billing-plans" className="text-lg font-semibold">
          {t('billing.choosePlan')}
        </h2>
        <SelectField
          label={t('billing.interval')}
          value={interval}
          onChange={(e) => setInterval(e.target.value)}
        >
          <option value="MONTH">{t('billing.monthly')}</option>
          <option value="YEAR">{t('billing.yearly')}</option>
        </SelectField>
      </div>
      <FormMessages action={action} />
      <ul className="grid gap-4 sm:grid-cols-2">
        {plans.map((p) => {
          const price =
            p.prices.find((x) => x.currency === currency && x.interval === interval) ??
            p.prices.find((x) => x.interval === interval);
          return (
            <li
              key={p.code}
              className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{p.name}</h3>
                {p.code === current && <Badge tone="info">{t('billing.currentPlan')}</Badge>}
              </div>
              <p className="text-sm">
                {price
                  ? t(interval === 'MONTH' ? 'billing.perEmployeeMonth' : 'billing.perEmployeeYear', {
                      price: money(price.unitAmount, price.currency, i18n.language),
                    })
                  : t('billing.noPrice')}
              </p>
              <p className="text-xs text-text-muted">
                {p.maxEmployees ? t('billing.upTo', { count: p.maxEmployees }) : t('billing.unlimited')}
                {p.features?.monitoringAddon ? ` · ${t('billing.monitoringIncluded')}` : ''}
              </p>
              <div className="mt-auto">
                <Button
                  size="sm"
                  disabled={disabled || !price || action.pending}
                  onClick={() => action.run({ planCode: p.code, interval, currency: price?.currency })}
                >
                  {t('billing.subscribe', { plan: p.name })}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
