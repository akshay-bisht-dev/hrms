# Runbook: backup and restore

Targets (Phase 1, 01 §4): **RPO 5 minutes, RTO 4 hours.** Drill: every quarter, and after any change to the
database schema's triggers or to the backup set-up.

## What is backed up

| Data | Production protection | Retention |
|---|---|---|
| MySQL (RDS) | Automated backups with point-in-time recovery (5-minute RPO); daily snapshot copied to a second region | 35 days PITR; snapshots 90 days |
| Object storage (documents, payslips, exports, screenshots) | S3 versioning + cross-region replication; buckets private, no public access | Versions kept 30 days after deletion; screenshot retention rules still apply |
| Redis | Not backed up: caches, rate limits and queues only. Queued jobs are re-created by the scheduler; nothing in Redis is the only copy of anything | — |
| Secrets (JWT keys, encryption key) | AWS Secrets Manager, replicated to the second region | — |

**The data-encryption key must be restorable with the database.** Without it, national IDs and bank account
numbers in the restored database cannot be read.

## Restore (production)

1. **Declare the incident** and stop writes if data is being damaged. Put the app in maintenance mode by
   scaling the API and worker services to 0.
2. **Choose the recovery point.** Pick the last good moment before the damage, from the audit log or the
   application logs. Write it down, in UTC.
3. **Restore to a new, isolated instance.** In RDS, use *Restore to point in time* into a new instance in the
   same VPC, with no application access. Never restore over the running instance.
4. **Verify the copy** before switching (the drill checks, below):
   - row counts are as expected;
   - the triggers are present, and the audit log refuses deletes;
   - the migration history matches the deployed release;
   - the app starts against it, signs someone in, reads data and downloads a stored file.
5. **Switch.** Point `DATABASE_URL` (Secrets Manager) at the new instance and run the release's migration
   step. It should be a no-op; if it is not, stop and investigate. Then scale the API and worker back up and
   watch the 5xx rate and queue alarms.
6. **Object storage.** If files were deleted or overwritten, restore the earlier S3 versions for the affected
   prefixes (`tenant/<id>/…`). Database rows hold the object keys; versioning keeps the bytes.
7. **Afterwards:**
   - keep the old instance for 7 days, then delete it;
   - write the incident record: what was lost between the recovery point and the incident, and who was told;
   - check whether privacy law requires a breach notification.

## Drill (local rehearsal of steps 3–4)

```bash
node --env-file=.env infrastructure/scripts/restore-drill.mjs
```

Needs the local stack (`docker compose up`), the API and the worker running, the load-test seed
(`node tests/load/seed.mjs`), and `mysqlbinlog` on the machine (`apt-get install mysql-server-core-8.0`).

The drill does the following:
1. Stores a real document through the API.
2. Takes a consistent backup that records its binary-log position.
3. Makes a change, waits, then makes a "harmful" change.
4. Restores into an isolated database and replays the binary log up to the moment between the two changes.
5. Checks the restored database and the app, then deletes the copy.

The report is written to `docs/sprints/sprint-12/restore-drill.json`.

**Last drill: 2026-11-28 — passed.**
- **Database:** 137 tables and 261,639 rows (45.8 MB dump).
- **Timings:** backup 2.1 s, restore 13.5 s, replay 0.2 s, verification 16.9 s, end to end 54 s.
- **Point in time:** the change made after the backup was recovered; the harmful change was not.

Problem found by the first drill and fixed: nine append-only triggers had a body ending in `;`. As a result,
`mysqldump` produced a dump that **could not be restored**. Migration `20261203000002_dump_safe_triggers`
recreated them, and `db-smoke` now fails if any trigger is not dump-safe.
