// @ts-check
/**
 * Notification catalog: every event the app tells people about, the placeholders it may use, and the default
 * wording. In-app items show the title and body. Emails carry the title and a link only ("open the app to see
 * the details"), so no personal detail, pay figure or screenshot ever travels by email (XC-01).
 * Companies may reword the title and email text, but only with the placeholders listed here.
 */

/** Categories people can switch email on or off for. In-app notifications are always kept. */
export const NOTIFICATION_CATEGORIES = /** @type {const} */ ([
  'approvals',
  'requests',
  'pay',
  'monitoring',
  'reports',
  'privacy',
  'recruitment',
]);

/**
 * @typedef {{ category: typeof NOTIFICATION_CATEGORIES[number], params: string[], title: string, body: string,
 *             email: string, link: string, label: string }} NotificationType
 * @type {Record<string, NotificationType>}
 */
export const NOTIFICATION_TYPES = {
  'leave.requested': {
    label: 'Leave request waiting for you',
    category: 'approvals',
    params: ['employee', 'leaveType', 'from', 'to'],
    title: '{{employee}} asked for leave',
    body: '{{leaveType}}, {{from}} to {{to}}.',
    email: 'A leave request is waiting for your decision.',
    link: '/attendance/approvals',
  },
  'leave.decided': {
    label: 'Your leave was decided',
    category: 'requests',
    params: ['decision', 'leaveType', 'from', 'to'],
    title: 'Your leave was {{decision}}',
    body: '{{leaveType}}, {{from}} to {{to}}.',
    email: 'There is an update on your leave request.',
    link: '/leave',
  },
  'attendance.correction_decided': {
    label: 'Your attendance correction was decided',
    category: 'requests',
    params: ['decision', 'date'],
    title: 'Your attendance correction was {{decision}}',
    body: 'For {{date}}.',
    email: 'There is an update on your attendance correction.',
    link: '/attendance',
  },
  'work.correction_decided': {
    label: 'Your work-time correction was decided',
    category: 'requests',
    params: ['decision', 'date'],
    title: 'Your work-time correction was {{decision}}',
    body: 'For {{date}}.',
    email: 'There is an update on your work-time correction.',
    link: '/work',
  },
  'wfh.decided': {
    label: 'Your work-from-home request was decided',
    category: 'requests',
    params: ['decision', 'from', 'to'],
    title: 'Your work-from-home request was {{decision}}',
    body: '{{from}} to {{to}}.',
    email: 'There is an update on your work-from-home request.',
    link: '/work',
  },
  'timesheet.decided': {
    label: 'Your timesheet was decided',
    category: 'requests',
    params: ['decision', 'week'],
    title: 'Your timesheet was {{decision}}',
    body: 'Week of {{week}}.',
    email: 'There is an update on your timesheet.',
    link: '/work/timesheet',
  },
  'work_report.decided': {
    label: 'Your daily report was decided',
    category: 'requests',
    params: ['decision', 'date'],
    title: 'Your daily report was {{decision}}',
    body: 'For {{date}}.',
    email: 'There is an update on your daily report.',
    link: '/work/report',
  },
  'payroll.payslip_ready': {
    label: 'Your payslip is ready',
    category: 'pay',
    params: ['period'],
    title: 'Your payslip for {{period}} is ready',
    body: 'You can view and download it in My payslips.',
    email: 'Your payslip is ready to view in the app.',
    link: '/payslips',
  },
  'screenshot.dispute_resolved': {
    label: 'Your screenshot dispute was resolved',
    category: 'monitoring',
    params: ['outcome'],
    title: 'Your screenshot dispute was resolved',
    body: 'Outcome: {{outcome}}.',
    email: 'There is an update on a screenshot you disputed.',
    link: '/work/screenshots',
  },
  'report.ready': {
    label: 'Your export is ready',
    category: 'reports',
    params: ['report'],
    title: 'Your export "{{report}}" is ready',
    body: 'Download it from Reports within 7 days.',
    email: 'An export you asked for is ready in the app.',
    link: '/reports',
  },
  'report.failed': {
    label: 'Your export failed',
    category: 'reports',
    params: ['report'],
    title: 'Your export "{{report}}" could not be created',
    body: 'Try again from Reports. If it keeps failing, contact support.',
    email: 'An export you asked for could not be created.',
    link: '/reports',
  },
  'recruitment.requisition_submitted': {
    label: 'A job requisition needs approval',
    category: 'recruitment',
    params: ['title'],
    title: 'Approve the requisition "{{title}}"',
    body: 'Someone asked to hire for this role.',
    email: 'A job requisition is waiting for your approval.',
    link: '/recruitment/requisitions',
  },
  'recruitment.requisition_decided': {
    label: 'Your requisition was decided',
    category: 'recruitment',
    params: ['title', 'decision'],
    title: 'Your requisition "{{title}}" was {{decision}}',
    body: 'See the details in Recruitment.',
    email: 'There is an update on your job requisition.',
    link: '/recruitment/requisitions',
  },
  'recruitment.interview_assigned': {
    label: 'You are interviewing someone',
    category: 'recruitment',
    params: ['role', 'when'],
    title: 'You are on an interview panel for {{role}}',
    body: 'Starts {{when}} (UTC). Add your feedback after the interview.',
    email: 'You have been added to an interview panel.',
    link: '/recruitment/interviews',
  },
  'recruitment.offer_submitted': {
    label: 'An offer needs approval',
    category: 'recruitment',
    params: ['role'],
    title: 'Approve an offer for {{role}}',
    body: 'An offer is waiting for a second person to approve it.',
    email: 'An offer is waiting for your approval.',
    link: '/recruitment/offers',
  },
  'recruitment.offer_responded': {
    label: 'A candidate answered an offer',
    category: 'recruitment',
    params: ['role', 'answer'],
    title: 'An offer for {{role}} was {{answer}}',
    body: 'See the offer in Recruitment.',
    email: 'A candidate answered an offer.',
    link: '/recruitment/offers',
  },
  'privacy.request_received': {
    label: 'A privacy request was received',
    category: 'privacy',
    params: ['type', 'due'],
    title: 'New privacy request: {{type}}',
    body: 'Due by {{due}}.',
    email: 'A new privacy request needs handling.',
    link: '/settings/privacy',
  },
  'privacy.request_closed': {
    label: 'Your privacy request was completed',
    category: 'privacy',
    params: ['type', 'outcome'],
    title: 'Your {{type}} request was {{outcome}}',
    body: 'See the details in My privacy requests.',
    email: 'There is an update on your privacy request.',
    link: '/me/privacy',
  },
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Placeholders used in a text. @param {string} text */
export const placeholdersIn = (text) => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]);

/** Replaces {{name}} with params (unknown names become empty). Values are plain text; escaping happens at output. */
export function fillTemplate(/** @type {string} */ text, /** @type {Record<string, string>} */ params) {
  return text.replace(PLACEHOLDER, (_, k) => String(params[k] ?? '').slice(0, 200));
}
