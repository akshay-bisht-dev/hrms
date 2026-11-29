import { apiFetch } from './api';

const post = (path, json) => apiFetch(path, { method: 'POST', json });
export const notificationsApi = {
  list: (unread = false) => apiFetch(`/api/v1/notifications${unread ? '?unread=true' : ''}`),
  unreadCount: () => apiFetch('/api/v1/notifications/unread-count'),
  read: (id) => post(`/api/v1/notifications/${id}/read`),
  readAll: () => post('/api/v1/notifications/read-all'),
  preferences: () => apiFetch('/api/v1/notifications/preferences'),
  setPreferences: (email) =>
    apiFetch('/api/v1/notifications/preferences', { method: 'PUT', json: { email } }),
  templates: () => apiFetch('/api/v1/notification-templates'),
  setTemplate: (key, body) =>
    apiFetch(`/api/v1/notification-templates/${key}`, { method: 'PUT', json: body }),
  resetTemplate: (key) => apiFetch(`/api/v1/notification-templates/${key}`, { method: 'DELETE' }),
  preview: (key, body) => post(`/api/v1/notification-templates/${key}/preview`, body),
};
