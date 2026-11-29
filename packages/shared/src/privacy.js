// @ts-check
/**
 * Privacy regimes and their response deadlines for data-subject requests (GLB-17). PROVISIONAL: deadlines are
 * the commonly cited statutory periods and have not been reviewed by a lawyer; the app shows them as such.
 * Extensions that some laws allow are recorded by the handler in the request notes.
 */
export const REGIMES = /** @type {const} */ ({
  GDPR: { label: 'EU GDPR', days: 30 },
  UK_GDPR: { label: 'UK GDPR', days: 30 },
  CCPA: { label: 'California CCPA/CPRA', days: 45 },
  DPDP: { label: 'India DPDP Act', days: 30 },
  LGPD: { label: 'Brazil LGPD', days: 15 },
  PIPEDA: { label: 'Canada PIPEDA', days: 30 },
  OTHER: { label: 'Other / company policy', days: 30 },
});
export const REGIMES_LEGALLY_REVIEWED = false;

const EU = new Set(
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO'.split(' '),
);

/** The regime for a work country (ISO 3166-1 alpha-2). @param {string | null | undefined} country */
export function regimeFor(country) {
  const c = String(country ?? '').toUpperCase();
  if (EU.has(c)) return 'GDPR';
  return { GB: 'UK_GDPR', US: 'CCPA', IN: 'DPDP', BR: 'LGPD', CA: 'PIPEDA' }[c] ?? 'OTHER';
}

export const DSR_TYPES = /** @type {const} */ ([
  'ACCESS',
  'PORTABILITY',
  'CORRECTION',
  'ERASURE',
  'OBJECTION',
  'RESTRICTION',
  'GRIEVANCE',
]);
