import { createApi } from '../src/main/core/api.js';
import { compareVersions } from '../src/main/core/version.js';

test('versions compare numerically; unreadable versions count as the oldest', () => {
  expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
  expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  expect(compareVersions('1.2.3', '1.3.0')).toBeLessThan(0);
  expect(compareVersions('garbage', '0.0.1')).toBeLessThan(0);
  expect(compareVersions(null, '0.0.0')).toBe(0);
});

test('every API call says which app version is calling', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(init.headers);
    return { status: 200, text: async () => JSON.stringify({ accessToken: 'a', refreshToken: 'r' }) };
  };
  const tokens = { get: async () => ({ refreshToken: 'x' }), save: async () => {}, clear: async () => {} };
  const api = createApi({ baseUrl: 'https://api.example.com', tokens, fetchImpl, version: '1.4.2' });
  await api.request('GET', '/agent/me');
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((h) => h['X-Agent-Version'] === '1.4.2')).toBe(true);
});
