import { ApiError, apiFetch } from './api';

const post = (path, json = {}) => apiFetch(path, { method: 'POST', json });
const R = '/api/v1/recruitment';
export const recruitmentApi = {
  requisitions: () => apiFetch(`${R}/requisitions`),
  createRequisition: (b) => post(`${R}/requisitions`, b),
  submitRequisition: (id) => post(`${R}/requisitions/${id}/submit`),
  decideRequisition: (id, b) => post(`${R}/requisitions/${id}/decision`, b),
  requisitionStatus: (id, status) => post(`${R}/requisitions/${id}/status`, { status }),
  postings: () => apiFetch(`${R}/postings`),
  createPosting: (b) => post(`${R}/postings`, b),
  postingStatus: (id, status) => post(`${R}/postings/${id}/status`, { status }),
  board: (id) => apiFetch(`${R}/postings/${id}/board`),
  careersPage: () => apiFetch(`${R}/careers-page`),
  setCareersPage: (b) => apiFetch(`${R}/careers-page`, { method: 'PUT', json: b }),
  candidates: (q = '') => apiFetch(`${R}/candidates${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  addCandidate: (b) => post(`${R}/candidates`, b),
  candidate: (id) => apiFetch(`${R}/candidates/${id}`),
  resumeUrl: (id) => post(`${R}/candidates/${id}/resume-url`),
  moveStage: (id, stage, note) => post(`${R}/applications/${id}/stage`, { stage, ...(note ? { note } : {}) }),
  reject: (id, reason) => post(`${R}/applications/${id}/reject`, { reason }),
  note: (id, note) => post(`${R}/applications/${id}/notes`, { note }),
  interviewerOptions: () => apiFetch(`${R}/interviewer-options`),
  interviews: () => apiFetch(`${R}/interviews`),
  interview: (id) => apiFetch(`${R}/interviews/${id}`),
  scheduleInterview: (b) => post(`${R}/interviews`, b),
  cancelInterview: (id) => post(`${R}/interviews/${id}/cancel`),
  feedback: (id, b) => post(`${R}/interviews/${id}/feedback`, b),
  offers: () => apiFetch(`${R}/offers`),
  createOffer: (b) => post(`${R}/offers`, b),
  submitOffer: (id) => post(`${R}/offers/${id}/submit`),
  decideOffer: (id, b) => post(`${R}/offers/${id}/decision`, b),
  sendOffer: (id) => post(`${R}/offers/${id}/send`),
  withdrawOffer: (id, reason) => post(`${R}/offers/${id}/withdraw`, { reason }),
  letterUrl: (id) => post(`${R}/offers/${id}/letter-url`),
  hire: (id, legalEntityId) => post(`${R}/offers/${id}/hire`, { legalEntityId }),
};

/** Public calls (no sign-in): the careers page and the candidate's offer link. */
async function publicCall(path, { method = 'GET', json } = {}) {
  const res = await fetch(`/api/v1/public${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: json !== undefined ? JSON.stringify(json) : undefined,
    credentials: 'omit',
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, body && typeof body === 'object' ? body : {});
  return body;
}
export const careersApi = {
  page: (slug) => publicCall(`/careers/${slug}`),
  job: (slug, job) => publicCall(`/careers/${slug}/jobs/${job}`),
  /** Uploads the resume straight to private storage, then applies with the returned token. */
  async apply(slug, job, file, form) {
    const start = await publicCall(`/careers/${slug}/jobs/${job}/resume-upload-url`, {
      method: 'POST',
      json: { fileName: file.name, mimeType: file.type, sizeBytes: file.size },
    });
    const put = await fetch(start.uploadUrl, { method: 'PUT', headers: start.headers, body: file });
    if (!put.ok) throw new ApiError(put.status, { title: 'The resume could not be uploaded. Try again.' });
    return publicCall(`/careers/${slug}/jobs/${job}/apply`, {
      method: 'POST',
      json: { ...form, uploadToken: start.uploadToken },
    });
  },
  offer: (token) => publicCall(`/offers/${token}`),
  respond: (token, b) => publicCall(`/offers/${token}/respond`, { method: 'POST', json: b }),
};
