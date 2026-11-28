// Integration: things people do at the same moment.
import { startHarness } from './helpers/harness.js';

let h;
let owner;
beforeAll(async () => {
  h = await startHarness();
  owner = await h.owner('concurrent');
});
afterAll(() => h.stop());

test('adding many employees at once gives each a different code (regression: codes collided under load)', async () => {
  const le = (await owner.call('get', '/companies/legal-entities').expect(200)).body.data[0];
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      owner
        .call('post', '/employees')
        .send({ firstName: `Par${i}`, legalEntityId: le.id, dateOfJoining: '2026-01-05' }),
    ),
  );
  expect(results.map((r) => r.status)).toEqual(Array(12).fill(201));
  const codes = results.map((r) => r.body.employeeCode);
  expect(new Set(codes).size).toBe(12);
});
