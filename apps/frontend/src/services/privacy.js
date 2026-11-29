import { apiFetch } from './api';

const post = (path, json = {}) => apiFetch(path, { method: 'POST', json });
export const privacyApi = {
  regimes: () => apiFetch('/api/v1/privacy/regimes'),
  mine: () => apiFetch('/api/v1/privacy/requests/me'),
  createOwn: (body) => post('/api/v1/privacy/requests/me', body),
  list: (status) => apiFetch(`/api/v1/privacy/requests${status ? `?status=${status}` : ''}`),
  record: (body) => post('/api/v1/privacy/requests', body),
  get: (id) => apiFetch(`/api/v1/privacy/requests/${id}`),
  start: (id) => post(`/api/v1/privacy/requests/${id}/start`),
  buildExport: (id) => post(`/api/v1/privacy/requests/${id}/export`),
  download: (id) => post(`/api/v1/privacy/requests/${id}/export/download`),
  erasurePlan: (id) => apiFetch(`/api/v1/privacy/requests/${id}/erasure-plan`),
  erase: (id) => post(`/api/v1/privacy/requests/${id}/erase`),
  close: (id, body) => post(`/api/v1/privacy/requests/${id}/close`, body),
};
