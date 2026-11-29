// @ts-check
/**
 * Resume parsing (REC-02): text extraction, then field heuristics. The parser is pluggable: an external parsing
 * service can replace `parseResumeText` behind the same result shape. The extracted text itself is not stored;
 * only the fields below are, so the record stays small and reviewable.
 */
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';

/** A short, common skills list; matching is case-insensitive on whole words. */
const SKILLS = [
  'JavaScript',
  'TypeScript',
  'Node.js',
  'React',
  'Vue',
  'Angular',
  'Python',
  'Java',
  'Kotlin',
  'Swift',
  'Go',
  'Rust',
  'C#',
  'C++',
  'PHP',
  'Ruby',
  'SQL',
  'MySQL',
  'PostgreSQL',
  'MongoDB',
  'Redis',
  'AWS',
  'Azure',
  'GCP',
  'Docker',
  'Kubernetes',
  'Terraform',
  'Linux',
  'Git',
  'HTML',
  'CSS',
  'Figma',
  'Excel',
  'Tableau',
  'Power BI',
  'Salesforce',
  'SAP',
  'Tally',
  'Accounting',
  'Payroll',
  'Recruiting',
  'Sales',
  'Marketing',
  'SEO',
  'Customer Support',
  'Project Management',
  'Agile',
  'Scrum',
  'Machine Learning',
  'Data Analysis',
];
const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {Buffer} bytes @param {string} mimeType
 * @returns {Promise<string>}
 */
export async function extractResumeText(bytes, mimeType) {
  if (mimeType === 'application/pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text);
  }
  const { value } = await mammoth.extractRawText({ buffer: bytes });
  return value;
}

/**
 * Fields a recruiter can check at a glance. Heuristics only: nothing is decided from them automatically.
 * @param {string} text
 */
export function parseResumeText(text) {
  const clean = text.split(String.fromCharCode(0)).join('').slice(0, 200_000);
  const email = clean.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)?.[0]?.toLowerCase() ?? null;
  const phone =
    clean
      .match(/(\+?\d[\d ()-]{7,}\d)/)?.[1]
      ?.replace(/\s+/g, ' ')
      .trim() ?? null;
  const links = [
    ...new Set(
      clean.match(/https?:\/\/[^\s)>\]]+|(?:www\.)?(?:linkedin\.com|github\.com)\/[^\s)>\]]+/gi) ?? [],
    ),
  ].slice(0, 5);
  const skills = SKILLS.filter((s) =>
    new RegExp(`(^|[^A-Za-z0-9+#])${escape(s)}($|[^A-Za-z0-9+#])`, 'i').test(clean),
  );
  const years = [...clean.matchAll(/(\d{1,2})\+?\s*(?:years|yrs)/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n <= 50);
  const firstLine =
    clean
      .split(/\n/)
      .map((l) => l.trim())
      .find((l) => /^[A-Za-z][A-Za-z .'-]{2,60}$/.test(l)) ?? null;
  return {
    name: firstLine,
    email,
    phone,
    links,
    skills,
    yearsOfExperience: years.length ? Math.max(...years) : null,
    characters: clean.length,
  };
}
