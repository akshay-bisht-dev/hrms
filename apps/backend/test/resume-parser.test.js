import { parseResumeText } from '../src/modules/recruitment/resume-parser.js';

test('pulls contact details, links, skills and experience from resume text', () => {
  const out = parseResumeText(`Priya Sharma
Senior Engineer — priya.sharma@Example.com — +91 98765 43210
https://github.com/priya  linkedin.com/in/priya-s
8+ years building React and Node.js services on AWS with Docker; some C++ and SQL.`);
  expect(out).toMatchObject({
    name: 'Priya Sharma',
    email: 'priya.sharma@example.com',
    phone: '+91 98765 43210',
    yearsOfExperience: 8,
  });
  expect(out.skills).toEqual(expect.arrayContaining(['React', 'Node.js', 'AWS', 'Docker', 'C++', 'SQL']));
  expect(out.skills).not.toContain('Go'); // no false match inside other words
  expect(out.links).toEqual(['https://github.com/priya', 'linkedin.com/in/priya-s']);
});

test('copes with empty or odd text', () => {
  expect(parseResumeText('')).toMatchObject({
    email: null,
    phone: null,
    skills: [],
    yearsOfExperience: null,
  });
});
