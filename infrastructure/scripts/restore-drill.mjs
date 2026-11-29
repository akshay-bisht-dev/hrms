// Backup and restore drill (Phase 1, 05 §Backups: quarterly restore test, documented runbook).
// Local rehearsal of the production procedure (RDS point-in-time restore to an isolated instance):
//   1. consistent logical backup that records its binary-log position;
//   2. a marker change (must survive) and, later, a simulated harmful change (must not);
//   3. restore into an isolated database and replay the binary log up to just before the incident;
//   4. verify: table row counts, the append-only audit trigger, stored-file references, and the real API
//      signing someone in and reading data from the restored database;
//   5. report timings (RTO) and the replay point (RPO).
// Development only: uses the local MySQL container's root account. Never run against production.
//   node infrastructure/scripts/restore-drill.mjs
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const CONTAINER = process.env.MYSQL_CONTAINER ?? 'hrms-mysql-1';
const SOURCE_DB = process.env.DRILL_SOURCE_DB ?? 'hrms';
const TARGET_DB = 'hrms_restore_drill';
const API = 'http://localhost:3100';
const OUT = path.resolve(process.env.DRILL_OUT ?? 'docs/sprints/sprint-12');
const root = path.resolve('.');
const timings = {};
const t0 = Date.now();
const step = async (name, fn) => {
  const s = Date.now();
  const out = await fn();
  timings[name] = Date.now() - s;
  console.log(`✓ ${name} (${timings[name]} ms)`);
  return out;
};

/** Runs a command inside the MySQL container as root. */
const inDb = (/** @type {string} */ cmd, input) =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'sh', '-c', cmd], {
    input,
    maxBuffer: 1024 * 1024 * 512,
  }).toString();
const sql = (/** @type {string} */ q, db = SOURCE_DB) =>
  inDb(`mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -N -B ${db} 2>/dev/null`, q).trim();
const counts = (/** @type {string} */ db) =>
  Object.fromEntries(
    sql(
      `SELECT table_name FROM information_schema.tables WHERE table_schema='${db}' AND table_type='BASE TABLE' ORDER BY 1`,
      db,
    )
      .split('\n')
      .filter(Boolean)
      .map((t) => [t, Number(sql(`SELECT COUNT(*) FROM \`${t}\``, db))]),
  );

mkdirSync(OUT, { recursive: true });
const marker = `DRILL-OK-${Date.now()}`;
const harmful = `DRILL-BAD-${Date.now()}`;

// 0. A real file stored through the API before the backup (checked again after the restore).
const SOURCE_API = process.env.DRILL_SOURCE_API ?? 'http://localhost:3000';
const ownerEmail = sql(
  "SELECT u.email FROM users u WHERE u.email LIKE 'load-owner-%' ORDER BY u.created_at LIMIT 1",
);
if (!ownerEmail)
  throw new Error('Run tests/load/seed.mjs first (the drill signs in as a seeded company owner)');
const signIn = async (base) => {
  const r = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ownerEmail, password: 'violet-tractor-91-lamp' }),
  });
  const b = await r.json();
  if (r.status !== 200) throw new Error(`sign-in on ${base} failed: ${r.status} ${JSON.stringify(b)}`);
  return b.accessToken;
};
const authed =
  (base, token) =>
  (p, init = {}) =>
    fetch(`${base}/api/v1${p}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
    });
const fileBytes = Buffer.from(
  `%PDF-1.4\n% restore drill ${Date.now()}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`,
);
const fileSha = createHash('sha256').update(fileBytes).digest('hex');
const stored = await step('store a document through the API (scanned by the worker)', async () => {
  const call = authed(SOURCE_API, await signIn(SOURCE_API));
  const emp = (await (await call('/employees?limit=1')).json()).data[0];
  const start = await (
    await call(`/employees/${emp.id}/documents/upload-url`, {
      method: 'POST',
      body: JSON.stringify({
        category: 'ID_PROOF',
        fileName: 'drill.pdf',
        mimeType: 'application/pdf',
        sizeBytes: fileBytes.length,
      }),
    })
  ).json();
  const put = await fetch(start.uploadUrl, { method: 'PUT', headers: start.headers, body: fileBytes });
  if (!put.ok) throw new Error(`upload failed: ${put.status}`);
  await call(`/employees/${emp.id}/documents/${start.documentId}/complete`, { method: 'POST' });
  for (let i = 0; i < 60; i++) {
    const r = await call(`/employees/${emp.id}/documents/${start.documentId}/download-url`);
    if (r.status === 200) return { employeeId: emp.id, documentId: start.documentId };
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error('The worker did not finish checking the document (is it running?)');
});

// 1. Backup.
const backup = await step('backup (mysqldump, consistent, with binlog position)', () => {
  const dump = execFileSync(
    'docker',
    [
      'exec',
      CONTAINER,
      'sh',
      '-c',
      `mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers --events --source-data=2 --set-gtid-purged=OFF --hex-blob ${SOURCE_DB} 2>/dev/null`,
    ],
    { maxBuffer: 1024 * 1024 * 1024 },
  );
  const m =
    /CHANGE (?:MASTER|REPLICATION SOURCE) TO (?:MASTER|SOURCE)_LOG_FILE='([^']+)', (?:MASTER|SOURCE)_LOG_POS=(\d+)/.exec(
      dump.toString('utf8', 0, 20000),
    );
  if (!m) throw new Error('The dump does not record a binary-log position');
  return {
    dump,
    file: m[1],
    pos: Number(m[2]),
    bytes: dump.length,
    sha256: createHash('sha256').update(dump).digest('hex'),
  };
});
const sourceCountsAtBackup = counts(SOURCE_DB);

// 2. A change after the backup that must be recovered, then an incident that must not.
const tenantId =
  sql("SELECT id FROM tenants WHERE name LIKE 'Load Co %' ORDER BY created_at LIMIT 1") ||
  sql('SELECT id FROM tenants ORDER BY created_at LIMIT 1');
sql(
  `INSERT INTO departments (id, tenant_id, name, code, created_at, updated_at) VALUES (UUID(), '${tenantId}', '${marker}', 'DRL${Date.now() % 100000}', NOW(3), NOW(3))`,
);
await new Promise((r) => setTimeout(r, 2100)); // a clear gap in time before the incident
const recoverTo = sql('SELECT DATE_FORMAT(NOW(), "%Y-%m-%d %H:%i:%s")');
await new Promise((r) => setTimeout(r, 1100));
sql(
  `INSERT INTO departments (id, tenant_id, name, code, created_at, updated_at) VALUES (UUID(), '${tenantId}', '${harmful}', 'BAD${Date.now() % 100000}', NOW(3), NOW(3))`,
);
const logs = sql('SHOW BINARY LOGS')
  .split('\n')
  .map((l) => l.split('\t')[0]);
const sinceBackup = logs.slice(logs.indexOf(backup.file));

// 3. Restore into an isolated database, then replay the log to just before the incident.
await step('restore into isolated database', () => {
  // The restored copy gets the application's own database user (production: the isolated instance's own).
  const appUser = decodeURIComponent(new URL(process.env.DATABASE_URL ?? 'mysql://hrms@x/hrms').username);
  sql(
    `DROP DATABASE IF EXISTS ${TARGET_DB}; CREATE DATABASE ${TARGET_DB} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; GRANT ALL ON ${TARGET_DB}.* TO '${appUser}'@'%';`,
    '',
  );
  inDb(`mysql -uroot -p"$MYSQL_ROOT_PASSWORD" ${TARGET_DB} 2>/dev/null`, backup.dump);
});
await step('point-in-time replay (binary log up to just before the incident)', () => {
  // Reads the log from the server like a replica would, then applies it to the restored database only.
  const pw = inDb('printf %s "$MYSQL_ROOT_PASSWORD"');
  execFileSync(
    'bash',
    [
      '-o',
      'pipefail',
      '-c',
      `mysqlbinlog --read-from-remote-server --host=127.0.0.1 --port=3306 --user=root --password="$PW" ` +
        `--start-position=${backup.pos} --stop-datetime="${recoverTo}" --database=${TARGET_DB} ` +
        `--rewrite-db="${SOURCE_DB}->${TARGET_DB}" ${sinceBackup.join(' ')} 2>/dev/null | ` +
        `docker exec -i ${CONTAINER} sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" 2>/dev/null'`,
    ],
    { env: { ...process.env, PW: pw }, maxBuffer: 1024 * 1024 * 64 },
  );
});

// 4. Verify.
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};
await step('verification', async () => {
  const restored = counts(TARGET_DB);
  const tables = Object.keys(sourceCountsAtBackup);
  const differ = tables.filter((t) => t !== 'departments' && restored[t] !== sourceCountsAtBackup[t]);
  check(
    'every table restored with the row count it had at backup time',
    differ.length === 0,
    differ.length ? `differs: ${differ.join(', ')}` : `${tables.length} tables`,
  );
  check(
    'the change made after the backup was recovered (point-in-time)',
    sql(`SELECT COUNT(*) FROM departments WHERE name='${marker}'`, TARGET_DB) === '1',
  );
  check(
    'the incident after the recovery point is not in the restore',
    sql(`SELECT COUNT(*) FROM departments WHERE name='${harmful}'`, TARGET_DB) === '0',
  );
  const triggers = sql(
    `SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='${TARGET_DB}'`,
    TARGET_DB,
  );
  check(
    'database triggers restored (append-only audit and access logs)',
    Number(triggers) > 0,
    `${triggers} triggers`,
  );
  let blocked = false;
  try {
    sql('DELETE FROM audit_logs LIMIT 1', TARGET_DB);
  } catch {
    blocked = true;
  }
  check('the audit log is still append-only after restore', blocked);
  const migrations = sql('SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL', TARGET_DB);
  check('migration history restored', Number(migrations) > 0, `${migrations} migrations`);

  // The real API on the restored database: sign in, read data, and download the stored file.
  const url = (process.env.DATABASE_URL ?? '').replace(/\/[^/?]+(\?|$)/, `/${TARGET_DB}$1`);
  const api = spawn(process.execPath, ['--env-file-if-exists=../../.env', 'src/server.js'], {
    cwd: path.join(root, 'apps/backend'),
    env: {
      ...process.env,
      PORT: '3100',
      DATABASE_URL: url,
      LOG_LEVEL: 'warn',
      AUTH_IP_LIMIT_PER_MIN: '1000',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  api.stderr.on('data', (d) => (stderr += d));
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      up = await fetch(`${API}/api/v1/auth/me`)
        .then((r) => r.status === 401)
        .catch(() => false);
      if (!up) await new Promise((r) => setTimeout(r, 500));
    }
    check('the API starts on the restored database', up, up ? '' : stderr.slice(-300));
    const token = await signIn(API).catch(
      (e) => (check('the API on the restored database signs a person in', false, String(e.message)), null),
    );
    if (token) {
      check('the API on the restored database signs a person in', true, ownerEmail);
      const call = authed(API, token);
      const emp = await call('/employees?limit=5');
      const body = await emp.json();
      check(
        'and reads company data',
        emp.status === 200 && body.data.length > 0,
        `${body.data?.length ?? 0} employees on the first page`,
      );
      const link = await call(`/employees/${stored.employeeId}/documents/${stored.documentId}/download-url`);
      const got =
        link.status === 200
          ? Buffer.from(await (await fetch((await link.json()).url)).arrayBuffer())
          : Buffer.alloc(0);
      check(
        'a file stored before the backup downloads intact through the restored app',
        createHash('sha256').update(got).digest('hex') === fileSha,
        `${got.length} bytes, sha-256 ${fileSha.slice(0, 12)}…`,
      );
    }
  } finally {
    api.kill();
  }
});
sql(`DROP DATABASE ${TARGET_DB}`, '');
sql(`DELETE FROM departments WHERE name IN ('${marker}', '${harmful}')`);

const report = {
  ranAt: new Date().toISOString(),
  source: SOURCE_DB,
  backup: { bytes: backup.bytes, sha256: backup.sha256, binlog: `${backup.file}:${backup.pos}` },
  recoveredTo: recoverTo,
  tables: Object.keys(sourceCountsAtBackup).length,
  rows: Object.values(sourceCountsAtBackup).reduce((a, b) => a + b, 0),
  timingsMs: timings,
  totalMs: Date.now() - t0,
  checks,
  passed: checks.every((c) => c.ok),
};
writeFileSync(path.join(OUT, 'restore-drill.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `\n${report.passed ? 'DRILL PASSED' : 'DRILL FAILED'} — report: ${path.relative(root, path.join(OUT, 'restore-drill.json'))}`,
);
process.exit(report.passed ? 0 : 1);
