// @ts-check
import { z } from 'zod';
import { Email } from './auth.js';
import { EMPLOYMENT_TYPES, WORK_MODES } from './employee.js';
import { Money } from './payroll.js';
import { patchOf } from './patch.js';

const Id = z.uuid();
const DateStr = z.iso.date();
const Text = (max) => z.string().trim().max(max);
const Name = (max = 120) => z.string().trim().min(1, 'Required').max(max);
const Currency = z.string().regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code');

/** Stages every pipeline has; companies add their own between "Applied" and "Offer". */
export const FIRST_STAGE = 'Applied';
export const OFFER_STAGE = 'Offer';
export const DEFAULT_STAGES = [FIRST_STAGE, 'Screening', 'Interview', OFFER_STAGE];

const RequisitionShape = z
  .object({
    title: Name(200),
    departmentId: Id.nullable().optional(),
    designationId: Id.nullable().optional(),
    headcount: z.number().int().min(1).max(1000).default(1),
    employmentType: z.enum(EMPLOYMENT_TYPES).default('FULL_TIME'),
    location: Text(150).nullable().optional(),
    budgetCurrency: Currency.nullable().optional(),
    budgetMin: Money.nullable().optional(),
    budgetMax: Money.nullable().optional(),
    justification: Text(5000).nullable().optional(),
  })
  .strict();
const budgetOrder = (/** @type {any} */ r, /** @type {any} */ ctx) => {
  if (r.budgetMin && r.budgetMax && Number(r.budgetMin) > Number(r.budgetMax))
    ctx.addIssue({
      code: 'custom',
      path: ['budgetMax'],
      message: 'The maximum must be at least the minimum',
    });
  if ((r.budgetMin || r.budgetMax) && !r.budgetCurrency)
    ctx.addIssue({ code: 'custom', path: ['budgetCurrency'], message: 'Choose the budget currency' });
};
export const RequisitionBody = RequisitionShape.superRefine(budgetOrder);
export const RequisitionPatch = patchOf(RequisitionShape).superRefine(budgetOrder);
export const DecisionBody = z
  .object({ decision: z.enum(['APPROVED', 'REJECTED']), note: Text(500).optional() })
  .strict();

const stages = z
  .array(z.string().trim().min(1).max(40))
  .min(2)
  .max(12)
  .refine((s) => s[0] === FIRST_STAGE && s.at(-1) === OFFER_STAGE, {
    message: `The first stage is "${FIRST_STAGE}" and the last is "${OFFER_STAGE}"`,
  })
  .refine((s) => new Set(s.map((x) => x.toLowerCase())).size === s.length, {
    message: 'Stage names must be different',
  });
const PostingShape = z
  .object({
    requisitionId: Id,
    title: Name(200),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Lowercase letters, digits and dashes')
      .max(120)
      .optional(),
    description: z.string().trim().min(20, 'Describe the role (at least 20 characters)').max(20_000),
    location: Text(150).nullable().optional(),
    workMode: z.enum(WORK_MODES).default('OFFICE'),
    isPublic: z.boolean().default(true),
    pipelineStages: stages.default(DEFAULT_STAGES),
    closesAt: z.iso.datetime().nullable().optional(),
  })
  .strict();
export const PostingBody = PostingShape;
export const PostingPatch = patchOf(PostingShape.omit({ requisitionId: true, slug: true }));
export const PostingStatusBody = z.object({ status: z.enum(['PUBLISHED', 'PAUSED', 'CLOSED']) }).strict();

export const CareersPageBody = z
  .object({
    enabled: z.boolean(),
    headline: Text(150).nullable().optional(),
    intro: Text(5000).nullable().optional(),
    privacyNotice: z
      .string()
      .trim()
      .min(50, 'Tell applicants how you use and keep their data (at least 50 characters)')
      .max(10_000),
  })
  .strict();

// ── Public careers page ──
export const ResumeUploadBody = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    mimeType: z.enum([
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]),
    sizeBytes: z
      .number()
      .int()
      .min(100)
      .max(5 * 1024 * 1024),
  })
  .strict();
export const ApplyBody = z
  .object({
    firstName: Name(100),
    lastName: Text(100).nullable().optional(),
    email: Email,
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{6,24}$/, 'Enter a phone number')
      .nullable()
      .optional(),
    coverNote: Text(5000).nullable().optional(),
    uploadToken: z.string().min(20).max(2000),
    privacyAccepted: z.literal(true, { message: 'Please read and accept the privacy notice' }),
    consentTalentPool: z.boolean().default(false),
    captchaToken: z.string().max(4000).optional(),
    /** Honeypot: people never see it; anything here means a bot. */
    website: z.string().max(200).optional(),
  })
  .strict();

// ── Pipeline ──
export const CandidateQuery = z
  .object({
    q: Text(100).optional(),
    postingId: Id.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export const ManualCandidateBody = z
  .object({
    postingId: Id,
    firstName: Name(100),
    lastName: Text(100).nullable().optional(),
    email: Email,
    phone: Text(24).nullable().optional(),
    source: z.enum(['REFERRAL', 'AGENCY', 'SOURCED', 'OTHER']).default('SOURCED'),
    note: Text(2000).optional(),
  })
  .strict();
export const MoveStageBody = z
  .object({ stage: z.string().trim().min(1).max(40), note: Text(2000).optional() })
  .strict();
export const RejectBody = z.object({ reason: z.string().trim().min(3).max(255) }).strict();
export const NoteBody = z.object({ note: z.string().trim().min(1).max(5000) }).strict();

export const InterviewBody = z
  .object({
    applicationId: Id,
    round: z.number().int().min(1).max(20).default(1),
    scheduledStart: z.iso.datetime(),
    scheduledEnd: z.iso.datetime(),
    mode: z.enum(['ONSITE', 'VIDEO', 'PHONE']),
    locationOrLink: Text(500).nullable().optional(),
    interviewerEmployeeIds: z.array(Id).min(1).max(10),
  })
  .strict()
  .refine((b) => b.scheduledEnd > b.scheduledStart, {
    path: ['scheduledEnd'],
    message: 'The end must be after the start',
  });
export const FeedbackBody = z
  .object({
    recommendation: z.enum(['STRONG_YES', 'YES', 'NO', 'STRONG_NO']),
    rating: z.number().int().min(1).max(5),
    scorecard: z.partialRecord(z.string().trim().min(1).max(60), z.number().int().min(1).max(5)).default({}),
    notes: Text(5000).optional(),
  })
  .strict();

export const OfferBody = z
  .object({
    applicationId: Id,
    currency: Currency,
    annualCtc: Money,
    joiningDate: DateStr,
    expiresOn: DateStr,
  })
  .strict()
  .refine((b) => b.expiresOn >= new Date().toISOString().slice(0, 10), {
    path: ['expiresOn'],
    message: 'Choose a date from today',
  });
export const OfferDecisionBody = DecisionBody;
export const OfferResponseBody = z
  .object({ decision: z.enum(['ACCEPT', 'DECLINE']), reason: Text(255).optional() })
  .strict();
export const WithdrawBody = z.object({ reason: z.string().trim().min(3).max(255) }).strict();
