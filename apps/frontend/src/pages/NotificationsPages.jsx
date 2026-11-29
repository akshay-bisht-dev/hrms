import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { notificationsApi } from '@/services/notifications';
import { FormMessages, useFormAction } from '@/hooks/useFormAction';
import { useAuth } from '@/context/AuthContext';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { errorMessage } from '@/utils/errors';

const card = 'rounded-[var(--radius-card)] border border-border bg-surface';
const CATEGORIES = ['approvals', 'requests', 'pay', 'monitoring', 'reports', 'privacy', 'recruitment'];

/** Your notifications, and which ones also come by email. */
export function NotificationsPage() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: () => notificationsApi.list(),
    refetchOnMount: 'always',
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const readAll = useFormAction(notificationsApi.readAll, () => {
    refresh();
    return null;
  });
  const read = async (n) => {
    if (!n.readAt) await notificationsApi.read(n.id).catch(() => {});
    refresh();
  };
  const rows = list.data?.data ?? [];
  const when = (d) => new Date(d).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold">{t('notifications.title')}</h1>
          <p className="mt-1 text-sm text-text-muted">{t('notifications.subtitle')}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={readAll.pending || !rows.some((n) => !n.readAt)}
          onClick={() => readAll.run()}
        >
          {t('notifications.readAll')}
        </Button>
      </header>
      <FormMessages action={readAll} />
      <section aria-label={t('notifications.title')} className={card}>
        {list.isError && <Alert tone="error">{errorMessage(list.error, t)}</Alert>}
        {list.isSuccess && rows.length === 0 && (
          <p className="p-5 text-sm text-text-muted">{t('notifications.none')}</p>
        )}
        <ul className="divide-y divide-slate-100">
          {rows.map((n) => (
            <li key={n.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3 text-sm">
              <div className="min-w-0">
                <p className={n.readAt ? '' : 'font-semibold'}>
                  {!n.readAt && <span className="sr-only">{t('notifications.unread')} </span>}
                  {n.title}
                </p>
                {n.body && <p className="text-text-muted">{n.body}</p>}
                <p className="text-xs text-text-muted">{when(n.createdAt)}</p>
              </div>
              <div className="flex items-center gap-2">
                {!n.readAt && <Badge tone="info">{t('notifications.new')}</Badge>}
                {n.link && (
                  <Button asChild size="sm" variant="secondary">
                    <Link to={n.link} onClick={() => read(n)}>
                      {t('notifications.open')}
                    </Link>
                  </Button>
                )}
                {!n.readAt && (
                  <Button size="sm" variant="ghost" onClick={() => read(n)}>
                    {t('notifications.markRead')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
      <Preferences />
    </div>
  );
}

function Preferences() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['notifications', 'prefs'], queryFn: notificationsApi.preferences });
  const [prefs, setPrefs] = useState(null);
  useEffect(() => {
    if (q.data) setPrefs(q.data.email);
  }, [q.data]);
  const save = useFormAction(
    () => notificationsApi.setPreferences(prefs),
    () => t('notifications.prefsSaved'),
  );
  if (!prefs) return null;
  return (
    <section className={`${card} flex flex-col gap-3 p-5`} aria-labelledby="notif-prefs">
      <h2 id="notif-prefs" className="text-lg font-semibold">
        {t('notifications.emailHeading')}
      </h2>
      <p className="text-sm text-text-muted">{t('notifications.emailHint')}</p>
      <FormMessages action={save} />
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">{t('notifications.emailHeading')}</legend>
        {CATEGORIES.map((c) => (
          <label key={c} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={prefs[c] ?? true}
              onChange={(e) => setPrefs({ ...prefs, [c]: e.target.checked })}
            />
            {t(`notifications.category.${c}`)}
          </label>
        ))}
      </fieldset>
      <div>
        <Button size="sm" disabled={save.pending} onClick={() => save.run()}>
          {t('common.save')}
        </Button>
      </div>
    </section>
  );
}

/** Company wording for notifications (company.profile.manage). */
export function NotificationTemplatesPage() {
  const { t } = useTranslation();
  const { can } = useAuth();
  const q = useQuery({
    queryKey: ['notification-templates'],
    queryFn: notificationsApi.templates,
    enabled: can('company.profile.manage'),
  });
  const [editing, setEditing] = useState(null);
  if (!can('company.profile.manage')) return <Alert tone="info">{t('notifTemplates.noAccess')}</Alert>;
  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-3xl font-bold">{t('notifTemplates.title')}</h1>
        <p className="mt-1 text-sm text-text-muted">{t('notifTemplates.subtitle')}</p>
      </header>
      {q.isError && <Alert tone="error">{errorMessage(q.error, t)}</Alert>}
      {editing && <TemplateForm key={editing.key} tpl={editing} onClose={() => setEditing(null)} />}
      <section className={card} aria-label={t('notifTemplates.title')}>
        <ul className="divide-y divide-slate-100">
          {(q.data?.data ?? []).map((x) => (
            <li key={x.key} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
              <div>
                <p className="font-medium">{x.label}</p>
                <p className="text-text-muted">{(x.current ?? x.default).title}</p>
              </div>
              <div className="flex items-center gap-2">
                {x.current && <Badge tone="info">{t('notifTemplates.customised')}</Badge>}
                <Button size="sm" variant="secondary" onClick={() => setEditing(x)}>
                  {t('notifTemplates.edit')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function TemplateForm({ tpl, onClose }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [f, setF] = useState(tpl.current ?? tpl.default);
  const [preview, setPreview] = useState(null);
  const done = (msg) => () => {
    qc.invalidateQueries({ queryKey: ['notification-templates'] });
    return msg;
  };
  const save = useFormAction(
    () => notificationsApi.setTemplate(tpl.key, { title: f.title, email: f.email }),
    done(t('notifTemplates.saved')),
  );
  const reset = useFormAction(
    () => notificationsApi.resetTemplate(tpl.key),
    () => {
      done('')();
      onClose();
      return null;
    },
  );
  const show = useFormAction(
    () => notificationsApi.preview(tpl.key, { title: f.title, email: f.email }),
    (p) => {
      setPreview(p);
      return null;
    },
  );
  return (
    <section className={`${card} flex flex-col gap-3 p-5`} aria-labelledby="tpl-edit">
      <div className="flex items-center justify-between gap-3">
        <h2 id="tpl-edit" className="text-lg font-semibold">
          {tpl.label}
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
      <p className="text-sm text-text-muted">
        {t('notifTemplates.placeholders')}{' '}
        {tpl.placeholders.length
          ? tpl.placeholders.map((p) => <code key={p} className="me-1">{`{{${p}}}`}</code>)
          : t('notifTemplates.none')}
      </p>
      <p className="text-xs text-text-muted">{t('notifTemplates.privacyHint')}</p>
      <FormMessages action={save} />
      <FormMessages action={reset} />
      <FormMessages action={show} />
      <Field
        label={t('notifTemplates.titleLabel')}
        value={f.title}
        maxLength={150}
        onChange={(e) => setF({ ...f, title: e.target.value })}
        error={save.errors.title}
      />
      <Field
        label={t('notifTemplates.emailLabel')}
        value={f.email}
        maxLength={1000}
        onChange={(e) => setF({ ...f, email: e.target.value })}
        error={save.errors.email}
      />
      {preview && (
        <div className="rounded-[var(--radius-control)] border border-border p-3 text-sm">
          <p className="font-semibold">{preview.title}</p>
          <p>{preview.email}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={save.pending} onClick={() => save.run()}>
          {t('common.save')}
        </Button>
        <Button size="sm" variant="secondary" disabled={show.pending} onClick={() => show.run()}>
          {t('notifTemplates.preview')}
        </Button>
        {tpl.current && (
          <Button size="sm" variant="ghost" disabled={reset.pending} onClick={() => reset.run()}>
            {t('notifTemplates.reset')}
          </Button>
        )}
      </div>
    </section>
  );
}
