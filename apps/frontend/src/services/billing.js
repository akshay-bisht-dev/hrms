import { apiFetch } from './api';

export const billingApi = {
  overview: () => apiFetch('/api/v1/billing'),
  checkout: (body) => apiFetch('/api/v1/billing/checkout', { method: 'POST', json: body }),
  portal: () => apiFetch('/api/v1/billing/portal', { method: 'POST', json: {} }),
};

/** Formats a decimal amount string (never a float) in its currency. Intl accepts decimal strings exactly. */
export function money(amount, currency, locale) {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}
