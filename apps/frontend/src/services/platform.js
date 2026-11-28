import { ApiError } from './api';

// The Super Admin console has its own short-lived token, kept in memory only and never shared with the
// company app. It is lost on reload on purpose: sign in again (password and two-step code).
let token = null;
let listeners = new Set();
export const platformSession = {
  get: () => token,
  set: (t) => {
    token = t;
    listeners.forEach((l) => l(t));
  },
  subscribe: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

async function call(path, { method = 'GET', json } = {}) {
  const res = await fetch(`/api/v1/platform${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
    credentials: 'omit',
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (res.status === 401 && token) platformSession.set(null); // expired or access removed
  if (!res.ok) throw new ApiError(res.status, body && typeof body === 'object' ? body : {});
  return body;
}

export const platformApi = {
  login: (body) => call('/auth/login', { method: 'POST', json: body }),
  me: () => call('/me'),
  tenants: (params = {}) =>
    call(`/tenants?${new URLSearchParams(Object.entries(params).filter(([, v]) => v))}`),
  tenant: (id) => call(`/tenants/${id}`),
  suspend: (id, reason) => call(`/tenants/${id}/suspend`, { method: 'POST', json: { reason } }),
  reactivate: (id, body) => call(`/tenants/${id}/reactivate`, { method: 'POST', json: body }),
  extendTrial: (id, body) => call(`/tenants/${id}/extend-trial`, { method: 'POST', json: body }),
  plans: () => call('/plans'),
  setPrice: (id, body) => call(`/plans/${id}/prices`, { method: 'PUT', json: body }),
  webhookEvents: () => call('/webhook-events'),
  audit: () => call('/audit'),
};
