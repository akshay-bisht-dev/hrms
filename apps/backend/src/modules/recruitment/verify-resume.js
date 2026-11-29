// @ts-check
import { createHash } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { audit } from '../../lib/audit.js';
import { db } from '../../lib/db.js';
import { extractResumeText, parseResumeText } from './resume-parser.js';

export const RESUME_MAX_BYTES = 5 * 1024 * 1024;
const TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/**
 * Worker: checks an uploaded resume really is a PDF or Word document within the size limit, then parses it.
 * Anything else is deleted and marked FAILED (recruiters never get a link to it).
 * @param {{ files: any, bucket: string }} deps @param {string} candidateId @param {string} key the object checked
 */
export async function verifyResume({ files, bucket }, candidateId, key) {
  const c = await db().candidate.findUnique({ where: { id: candidateId } });
  if (!c || c.deletedAt || c.resumeKey !== key || c.resumeScanStatus !== 'PENDING') return 'SKIPPED';
  const fail = async (/** @type {string} */ reason) => {
    await files.remove(bucket, key).catch(() => {});
    await db().candidate.update({
      where: { id: c.id },
      data: { resumeScanStatus: 'FAILED', resumeKey: null },
    });
    await audit(db(), {
      actorType: 'SYSTEM',
      action: 'recruitment.resume_rejected',
      entityType: 'Candidate',
      entityId: c.id,
      changes: { reason },
    });
    return 'FAILED';
  };
  let body;
  try {
    body = await files.get(bucket, key);
  } catch {
    return fail('missing');
  }
  if (body.length > RESUME_MAX_BYTES) return fail('too_large');
  const type = await fileTypeFromBuffer(body);
  const mime = type ? /** @type {Record<string, string>} */ (TYPES)[type.ext] : undefined;
  if (!mime) return fail(`type:${type?.ext ?? 'unknown'}`);
  let parsed = null;
  try {
    parsed = parseResumeText(await extractResumeText(body, mime));
  } catch {
    parsed = { error: 'Could not read the text of this file' };
  }
  await db().candidate.update({
    where: { id: c.id },
    data: {
      resumeScanStatus: 'CLEAN',
      parsedProfile: { ...parsed, sha256: createHash('sha256').update(body).digest('hex') },
    },
  });
  return 'CLEAN';
}
