import { NOTIFICATION_TYPES, fillTemplate, placeholdersIn } from '../src/notifications.js';
import { templateErrors } from '../src/schemas/notifications.js';

test('every default wording uses only its own placeholders', () => {
  for (const [key, t] of Object.entries(NOTIFICATION_TYPES)) {
    for (const text of [t.title, t.body, t.email])
      for (const p of placeholdersIn(text)) expect([key, t.params.includes(p)]).toEqual([key, true]);
    expect(t.link.startsWith('/')).toBe(true);
  }
});

test('templates fill known placeholders and drop unknown ones', () => {
  expect(fillTemplate('Hi {{ name }}, {{x}}!', { name: 'Asha' })).toBe('Hi Asha, !');
});

test('company wording is checked: placeholders, no markup, no links', () => {
  expect(
    templateErrors('leave.decided', { title: 'Leave {{decision}}', email: 'Update on your leave.' }),
  ).toEqual([]);
  expect(
    templateErrors('leave.decided', { title: 'Salary {{salary}}', email: 'ok text' })[0].message,
  ).toMatch(/Unknown placeholder \{\{salary\}\}/);
  expect(templateErrors('leave.decided', { title: '<b>x</b>', email: 'ok text' })).toHaveLength(1);
  expect(
    templateErrors('leave.decided', { title: 'ok title', email: 'Go to https://evil.example' }),
  ).toHaveLength(1);
});
