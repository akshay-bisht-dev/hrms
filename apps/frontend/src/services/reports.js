import { apiFetch } from './api';

export const reportsApi = {
  catalog: () => apiFetch('/api/v1/reports/catalog'),
  analytics: (months = 12) => apiFetch(`/api/v1/reports/analytics?months=${months}`),
  exports: () => apiFetch('/api/v1/reports/exports'),
  request: (report, params) =>
    apiFetch('/api/v1/reports/exports', { method: 'POST', json: { report, params } }),
  download: (id) => apiFetch(`/api/v1/reports/exports/${id}/download`, { method: 'POST', json: {} }),
};
