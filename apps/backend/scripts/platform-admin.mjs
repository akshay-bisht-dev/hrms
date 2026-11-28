// Grants or removes Super Admin (platform console) access. Run on a trusted machine with database access:
//   npm run platform:admin -w apps/backend -- grant someone@example.com OWNER
//   npm run platform:admin -w apps/backend -- revoke someone@example.com
//   npm run platform:admin -w apps/backend -- list
// The person must already have a verified account with two-step verification set up. There is no API for this,
// on purpose: nobody can make themselves a platform admin through the app. Every change is audited.
import { newId } from '@hrms/shared/ids';
import { initDb, platformDb } from '../src/lib/db.js';

const ROLES = ['OWNER', 'SUPPORT', 'BILLING', 'SECURITY'];
const [cmd, email, role = 'SUPPORT'] = process.argv.slice(2);
const fail = (/** @type {string} */ m) => {
  console.error(m);
  process.exit(1);
};
if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set');
initDb(process.env.DATABASE_URL);
const db = platformDb();
const log = (/** @type {string} */ action, /** @type {string} */ userId, /** @type {object} */ changes) =>
  db.auditLog.create({
    data: {
      id: newId(),
      tenantId: null,
      actorType: 'SYSTEM',
      action,
      entityType: 'PlatformAdmin',
      entityId: userId,
      changes,
    },
  });

try {
  if (cmd === 'list') {
    const rows = await db.platformAdmin.findMany({ include: { user: true }, orderBy: { createdAt: 'asc' } });
    for (const r of rows)
      console.log(`${r.role.padEnd(8)} ${r.user.email}  (since ${r.createdAt.toISOString().slice(0, 10)})`);
    if (!rows.length) console.log('No platform admins.');
  } else if (cmd === 'grant' || cmd === 'revoke') {
    if (!email) fail(`Usage: ${cmd} <email>${cmd === 'grant' ? ' <OWNER|SUPPORT|BILLING|SECURITY>' : ''}`);
    const user = await db.user.findUnique({
      where: { email: email.toLowerCase() },
      include: { platformAdmin: true },
    });
    if (!user) fail('No account with that email');
    if (cmd === 'revoke') {
      if (!user.platformAdmin) fail('That person is not a platform admin');
      await db.platformAdmin.delete({ where: { userId: user.id } });
      await log('platform.admin_revoked', user.id, { role: user.platformAdmin.role });
      console.log(`Removed platform access for ${user.email}. Their console token stops working at once.`);
    } else {
      if (!ROLES.includes(role)) fail(`Role must be one of ${ROLES.join(', ')}`);
      if (user.status !== 'ACTIVE' || !user.emailVerifiedAt)
        fail('The account must be active with a verified email');
      const mfa = await db.mfaFactor.count({
        where: { userId: user.id, type: 'TOTP', confirmedAt: { not: null } },
      });
      if (!mfa) fail('The person must set up two-step verification first (Settings → Security)');
      await db.platformAdmin.upsert({
        where: { userId: user.id },
        create: { id: newId(), userId: user.id, role: /** @type {any} */ (role) },
        update: { role: /** @type {any} */ (role) },
      });
      await log('platform.admin_granted', user.id, { role, previous: user.platformAdmin?.role ?? null });
      console.log(`${user.email} is now a platform ${role}. They sign in at /platform.`);
    }
  } else {
    fail('Usage: platform-admin.mjs list | grant <email> <role> | revoke <email>');
  }
} finally {
  await db.$disconnect();
}
