import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { careersApi } from '@/services/recruitment';
import { money } from '@/services/billing';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';

/** Public pages share a plain frame: the company's name, no app navigation, no sign-in. */
function Frame({ company, children }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen bg-bg">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto max-w-3xl px-4 py-4">
          <p className="text-lg font-semibold">{company ?? ''}</p>
        </div>
      </header>
      <main id="main" className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8">
        {children}
      </main>
      <footer className="mx-auto max-w-3xl px-4 pb-8 text-xs text-text-muted">
        {t('careers.poweredBy')}
      </footer>
    </div>
  );
}

const typeLabel = (t, j) =>
  [t(`careers.employmentType.${j.employmentType}`), t(`careers.workMode.${j.workMode}`), j.location]
    .filter(Boolean)
    .join(' · ');

export function CareersHome() {
  const { t } = useTranslation();
  const { slug } = useParams();
  const q = useQuery({ queryKey: ['careers', slug], queryFn: () => careersApi.page(slug), retry: false });
  if (q.isError)
    return (
      <Frame>
        <Alert tone="info">{t('careers.notFound')}</Alert>
      </Frame>
    );
  if (!q.data) return <Frame />;
  const p = q.data;
  return (
    <Frame company={p.company}>
      <header>
        <h1 className="text-3xl font-bold">
          {p.headline || t('careers.defaultHeadline', { company: p.company })}
        </h1>
        {p.intro && <p className="mt-2 whitespace-pre-line text-text-muted">{p.intro}</p>}
      </header>
      <section aria-labelledby="open-jobs" className={card}>
        <h2 id="open-jobs" className="px-5 pt-4 text-lg font-semibold">
          {t('careers.openJobs')}
        </h2>
        {p.jobs.length === 0 ? (
          <p className="p-5 text-sm text-text-muted">{t('careers.noJobs')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {p.jobs.map((j) => (
              <li key={j.slug} className="px-5 py-3">
                <Link to={`/careers/${slug}/${j.slug}`} className="font-medium underline">
                  {j.title}
                </Link>
                <p className="text-sm text-text-muted">{typeLabel(t, j)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Frame>
  );
}

/** Loads Cloudflare Turnstile only when the company's page uses it. */
function Captcha({ siteKey, onToken }) {
  useEffect(() => {
    if (!siteKey) return undefined;
    window.hrmsCaptcha = onToken;
    if (!document.getElementById('cf-turnstile')) {
      const s = document.createElement('script');
      s.id = 'cf-turnstile';
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
      s.async = true;
      document.head.append(s);
    }
    return () => {
      delete window.hrmsCaptcha;
    };
  }, [siteKey, onToken]);
  if (!siteKey) return null;
  return <div className="cf-turnstile" data-sitekey={siteKey} data-callback="hrmsCaptcha" />;
}

export function CareersJob() {
  const { t } = useTranslation();
  const { slug, job } = useParams();
  const q = useQuery({
    queryKey: ['careers', slug, job],
    queryFn: () => careersApi.job(slug, job),
    retry: false,
  });
  const [f, setF] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    coverNote: '',
    consentTalentPool: false,
    privacyAccepted: false,
    website: '',
  });
  const [file, setFile] = useState(null);
  const [captchaToken, setCaptchaToken] = useState(undefined);
  const [done, setDone] = useState(false);
  const apply = useFormAction(
    () =>
      careersApi.apply(slug, job, file, {
        firstName: f.firstName,
        ...(f.lastName ? { lastName: f.lastName } : {}),
        email: f.email,
        ...(f.phone ? { phone: f.phone } : {}),
        ...(f.coverNote ? { coverNote: f.coverNote } : {}),
        consentTalentPool: f.consentTalentPool,
        privacyAccepted: f.privacyAccepted,
        ...(f.website ? { website: f.website } : {}),
        ...(captchaToken ? { captchaToken } : {}),
      }),
    () => {
      setDone(true);
      return null;
    },
  );
  if (q.isError)
    return (
      <Frame>
        <Alert tone="info">{t('careers.jobGone')}</Alert>
        <Link to={`/careers/${slug}`} className="underline">
          {t('careers.allJobs')}
        </Link>
      </Frame>
    );
  if (!q.data) return <Frame />;
  const { company, job: j, privacyNotice, captchaSiteKey } = q.data;
  const set = (k) => (e) =>
    setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Frame company={company}>
      <Link to={`/careers/${slug}`} className="text-sm underline">
        {t('careers.allJobs')}
      </Link>
      <article className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold">{j.title}</h1>
        <p className="text-text-muted">{typeLabel(t, j)}</p>
        <div className="whitespace-pre-line">{j.description}</div>
      </article>
      {done ? (
        <Alert tone="success">{t('careers.thanks', { company })}</Alert>
      ) : (
        <form
          className={`${card} flex flex-col gap-3 p-5`}
          onSubmit={(e) => {
            e.preventDefault();
            apply.run();
          }}
        >
          <h2 className="text-lg font-semibold">{t('careers.applyHeading')}</h2>
          <FormMessages action={apply} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t('careers.firstName')}
              required
              autoComplete="given-name"
              value={f.firstName}
              onChange={set('firstName')}
              error={apply.errors.firstName}
            />
            <Field
              label={t('careers.lastName')}
              autoComplete="family-name"
              value={f.lastName}
              onChange={set('lastName')}
            />
            <Field
              label={t('careers.email')}
              type="email"
              required
              autoComplete="email"
              value={f.email}
              onChange={set('email')}
              error={apply.errors.email}
            />
            <Field
              label={t('careers.phone')}
              type="tel"
              autoComplete="tel"
              value={f.phone}
              onChange={set('phone')}
              error={apply.errors.phone}
            />
          </div>
          <div className="flex flex-col gap-1 text-sm font-medium">
            <label htmlFor="resume-file">{t('careers.resume')}</label>
            <input
              id="resume-file"
              type="file"
              required
              aria-describedby="resume-hint"
              accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <span id="resume-hint" className="text-xs font-normal text-text-muted">
              {t('careers.resumeHint')}
            </span>
          </div>
          <Field
            label={t('careers.coverNote')}
            value={f.coverNote}
            maxLength={5000}
            onChange={set('coverNote')}
          />
          {/* Hidden from people; bots fill it in. */}
          <div aria-hidden="true" className="hidden">
            <label>
              Website
              <input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} />
            </label>
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">{t('careers.privacyHeading')}</summary>
            <p className="mt-2 whitespace-pre-line text-text-muted">{privacyNotice}</p>
          </details>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" required checked={f.privacyAccepted} onChange={set('privacyAccepted')} />
            {t('careers.privacyAccept')}
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={f.consentTalentPool} onChange={set('consentTalentPool')} />
            {t('careers.talentPool')}
          </label>
          <Captcha siteKey={captchaSiteKey} onToken={setCaptchaToken} />
          <div>
            <Button type="submit" disabled={apply.pending || !file}>
              {t('careers.submit')}
            </Button>
          </div>
        </form>
      )}
    </Frame>
  );
}

/** The candidate's answer page, from the link in their email. */
export function OfferResponse() {
  const { t, i18n } = useTranslation();
  const { token } = useParams();
  const q = useQuery({
    queryKey: ['offer-link', token],
    queryFn: () => careersApi.offer(token),
    retry: false,
  });
  const [reason, setReason] = useState('');
  const [answer, setAnswer] = useState(null);
  const respond = useFormAction(
    (decision) =>
      careersApi.respond(token, { decision, ...(decision === 'DECLINE' && reason ? { reason } : {}) }),
    (r) => {
      setAnswer(r.status);
      return null;
    },
  );
  if (q.isError)
    return (
      <Frame>
        <Alert tone="info">{q.error?.status === 404 ? t('offerLink.gone') : errorMessage(q.error, t)}</Alert>
      </Frame>
    );
  if (!q.data) return <Frame />;
  const o = q.data;
  const status = answer ?? o.status;
  return (
    <Frame company={o.company}>
      <h1 className="text-3xl font-bold">{t('offerLink.title', { role: o.role })}</h1>
      <section className={`${card} flex flex-col gap-2 p-5`}>
        <p>{t('offerLink.hello', { name: o.candidate, company: o.company })}</p>
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-text-muted">{t('offerLink.ctc')}</dt>
            <dd className="font-semibold">{money(o.annualCtc, o.currency, i18n.language)}</dd>
          </div>
          <div>
            <dt className="text-text-muted">{t('offerLink.joining')}</dt>
            <dd className="font-semibold">{o.joiningDate}</dd>
          </div>
          <div>
            <dt className="text-text-muted">{t('offerLink.respondBy')}</dt>
            <dd className="font-semibold">{o.expiresOn}</dd>
          </div>
        </dl>
        {o.letterUrl && (
          <div>
            <Button asChild variant="secondary" size="sm">
              <a href={o.letterUrl} rel="noreferrer">
                {t('offerLink.letter')}
              </a>
            </Button>
          </div>
        )}
      </section>
      <FormMessages action={respond} />
      {status === 'SENT' ? (
        <section className={`${card} flex flex-col gap-3 p-5`}>
          <div className="flex flex-wrap gap-2">
            <Button disabled={respond.pending} onClick={() => respond.run('ACCEPT')}>
              {t('offerLink.accept')}
            </Button>
          </div>
          <Field
            label={t('offerLink.declineReason')}
            value={reason}
            maxLength={255}
            onChange={(e) => setReason(e.target.value)}
          />
          <div>
            <Button variant="secondary" disabled={respond.pending} onClick={() => respond.run('DECLINE')}>
              {t('offerLink.decline')}
            </Button>
          </div>
        </section>
      ) : (
        <Alert tone={status === 'ACCEPTED' ? 'success' : 'info'}>
          {t(`offerLink.status.${status}`, { company: o.company })}
        </Alert>
      )}
    </Frame>
  );
}
